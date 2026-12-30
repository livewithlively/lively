// 중앙 박스 — 큐레이트 설정 카탈로그(허용 루트·하네스 플래그·세션 타입). terminal-sessions.ts 분할(#1313 R15).
//  순수 상수·타입·무의존 순수함수만 둔다(다른 terminal 모듈이 전부 이 파일을 딛고 선다 — 역방향 import 금지).
import type { SessionKind } from "../sessions/session-kind.js";
import type { LabelSource } from "../sessions/session-label-source.js";   // #4418 — 타입만(노드 번들에도 들어간다)
import type { SessionStopNote } from "../sessions/session-state.js";   // #4695 — 타입만(이 모듈은 노드 번들에도 들어간다)
import type { SessionEndForRow } from "../sessions/session-end.js";   // #4783 — 타입만(같은 이유)
import type { ReportedState } from "./phase.js";
import path from "node:path";
import { nodeCodexBin } from "./node-codex-bin.js";
import os from "node:os";
import { CLAUDE_AI_CONNECTORS_OFF_ENV, CODEX_APPS_OFF_ARGV } from "./claude-ai-connectors-off.js";   // #4427 · #6302 — import 0 인 잎(대화 런타임과 한 벌)

// 게이트웨이가 launchd/nohup 로 떠 PATH 에 brew 가 없을 수 있어 절대경로 우선(env 오버라이드 가능).
export const TMUX_BIN = process.env.TMUX_BIN || "/opt/homebrew/bin/tmux";
/** psmux(윈도우 네이티브 tmux 구현)인가 — 파일명으로 판정한다(경로·확장자 무관). 원래 terminal-pty 에 있던 것을 여기(leaf)로
 *  내렸다(#1791): tmux-exec 의 sessionGone 도 이 판정이 필요한데 terminal-pty 는 그 위층이라 역방향 import 가 된다. */
export const isPsmuxBin = (bin: string): boolean => /(^|[\\/])psmux(\.exe)?$/i.test(String(bin || ""));

// pane(세션 안 shell/Claude) 로케일 — 한글(멀티바이트·더블폭) 편집 정상화(#633). ⚠ TMUX_ENV(tmux-exec.ts)는 tmux **CLI**
//  호출에만 UTF-8 을 준다 — 그 값은 pane 까지 전달되지 않는다. tmux 는 LANG/LC_* 를 update-environment 기본
//  목록에 넣지 않아, pane 프로세스는 **tmux 서버**의 env 를 상속하는데 서버가 launchd/nohup 로 LANG 없이 뜨면
//  pane 이 C/POSIX 로케일이 된다(실측: 라이브 box- 세션의 claude/zsh pane 은 LANG/LC_* 가 전혀 없음 = C).
//  C 로케일에선 zsh/readline 이 한글을 바이트폭으로 오산(글자당 1이 아닌 3열 등)해, 평범한 타이핑은 멀쩡해 보여도
//  단어이동(Option+←/→ = Meta-b/f)·중간삽입 시 커서 열이 어긋나 줄이 뒤섞이고 같은 글자가 반복 입력된다(#633).
//  → new-session 에 **세션스코프 -e** 로 UTF-8 로케일을 pane 에 직접 주입한다(전역/타세션 누수 없음 — 기존
//  -e CLAUDE_CONFIG_DIR 패턴과 동일). 값: 게이트웨이 env 의 UTF-8 로케일을 재사용(호스트에 실재하는 유효값),
//  없으면 플랫폼 기본 — macOS=en_US.UTF-8, Linux=C.UTF-8(glibc 에 항상 존재. en_US.UTF-8 은 미생성일 수 있음).
//  (⚠ 이미 떠 있는 pane 의 env 는 exec 시점에 고정 → 이 수정은 **새 세션**에만 적용. 옛 세션은 재생성 시 정상화.)
export const PANE_LOCALE: string = (() => {
  const cur = process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG || "";
  if (/utf-?8/i.test(cur)) return cur;
  return process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8";
})();

// ── 큐레이트 허용 루트 ──
export interface Root {
  key: string; label: string; base: string; perUser?: boolean;
  /**
   * 격리 멤버(#524)의 파일 op 가 이 자리를 보는 기준 경로(profiles.resolveRootPath). 없으면 종전 규칙 — 개인 = 멤버 홈/box,
   *  그 밖 = 공유 자리(LIVELY_SHARED_DIR). 자리마다 기준이 다를 때만 적는다(#4673 apps — 매니지드 세션 경로 `/work/apps` 는 없다).
   */
  isolatedBase?: string;
  /** false = 이 자리에서는 세션(셸)을 열지 않는다 — 세션 만들기 폼의 자리 목록에서 빠진다(#4673 apps · 판정은 #4687 sessionCwdRefusal). */
  session?: boolean;
}

// ── 왜 상수가 아니라 함수인가 ───────────────────────────────────────────────
//
// 종전엔 `export const ROOTS = [...]` 였다. 모듈 로드 시점에 `process.env` 한 번 읽고 끝 — 즉
//  **프로세스 하나 = 워크스페이스 하나**라는 가정이 이 상수에 굳어 있었다.
//
// 게이트웨이 하나가 여러 워크스페이스를 서비스하는 배포에서는 그 가정이 곧 사고다: 파일 탐색기·
//  세션 생성·디스크 가드가 전부 **첫 번째로 로드될 때의 테넌트** 경로를 본다. 남의 파일이 보인다.
//
// 그래서 값을 **호출 시점에** 만든다. 상수를 남겨두지 않는 것이 중요하다 — 남겨두면 누군가
//  그걸 쓰고, 그 한 곳이 유출 경로가 된다("빠뜨릴 곳이 존재하지 않게" 가 이 설계 전체의 규율이다).
//
// ⚠ 이 파일은 terminal 모듈들이 전부 딛고 서는 **leaf** 다(머리말) — `org/tenant-context.js` 를
//  import 하면 역방향 의존이 된다. 그래서 슬러그는 **주입**받는다(부팅 배선이 꽂는다).

/** 이 요청의 테넌트 슬러그. 단일 테넌트 배포에서는 언제나 null(종전 동작). */
export type TenantSlugResolver = () => string | null;
let slugResolver: TenantSlugResolver = () => null;

/** 부팅 배선이 한 번 꽂는다. 안 꽂으면 단일 테넌트 그대로다. */
export function installTenantSlugResolver(fn: TenantSlugResolver): void {
  slugResolver = fn;
}

/** 슬러그는 경로에 들어간다 — 형식을 통과 못 하면 **테넌트 경로를 쓰지 않는다**(폴백이 아니라 무시). */
const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** 사람에게 보여 줄 형식 설명 — 배선을 고치는 쪽이 규칙을 추측하지 않게(정규식과 한 자리). */
export const TENANT_SLUG_SHAPE = "소문자·숫자로 시작, 소문자·숫자·하이픈 1~63자";

/**
 * 이 값이 테넌트 슬러그로 **쓰일 수 있나** (#2600 T2).
 *
 * `tenantSlug()` 는 형식을 통과 못 한 값을 «없음»(null)으로 **접는다** — 요청 경로에서는 그게 맞다
 *  (단일 테넌트로 떨어지는 안전한 기본값). 그런데 **부팅에서 배선을 검사하는 쪽**은 «접혔다»와
 *  «애초에 없었다»를 구별해야 한다: 접히면 그 프로세스는 슬러그를 실어 줬는데도 테넌트를 모르는
 *  상태로 살아 있고, 그 사실은 첫 attach 에서야 드러난다. 그래서 같은 자로 재는 술어를 따로 낸다.
 */
export function tenantSlugIsWellFormed(s: string): boolean {
  return SAFE_SLUG.test(s);
}

/**
 * 지금 이 요청의 테넌트 슬러그(형식 검증 통과분만). 없으면 null = 단일 테넌트.
 *  ⚠ 이 값은 경로·컨테이너 이름에 들어가므로 **여기서 한 번만** 검증한다 — 호출부마다 다시 재면 갈린다.
 */
export function tenantSlug(): string | null {
  const s = slugResolver();
  return s && SAFE_SLUG.test(s) ? s : null;
}

/** registry 의 primary 워크스페이스 이름 — `org/tenancy/registry.PRIMARY_SLUG` 와 같아야 한다(번들 경계로 import 하지 못한다 · catalog.test 가 맞춘다). */
export const REGISTRY_PRIMARY_SLUG = "primary";

/**
 * 테넌트별 루트의 base 디렉터리. 템플릿에 `{slug}` 를 넣어 쓴다
 * (예: `LIVELY_TENANT_ROOT_TEMPLATE=/var/lib/lvly/tenants/{slug}/work`).
 * 템플릿이 없거나 컨텍스트가 없거나 registry 의 primary 면 null → 종전 경로.
 */
function tenantRootBase(): string | null {
  // 셀프호스트 registry(#1750 S3) — 템플릿 미설정이면 홈 아래 기본 자리로 워크스페이스별 파일루트를 가른다.
  //  primary 는 종전 경로 그대로다(기존 파일 무회귀) — 요청에선 slug 가 없고, 정비가 이름 «primary» 를 달고 오면 아래 가드가 받는다. DB 만 갈라지고 파일이
  //  섞이면 파일 탐색기에서 곧바로 남의 파일이 보인다 — 그래서 기본값이 있어야 한다(옵트인이 아니라).
  //  ⚠ #2599 T3 — 이 술어의 **정본은 `org/tenancy/state.registryModeActive()`** 이고, 다른 인라인
  //   재구현 3곳은 그 호출로 접었다. 여기만 남긴 이유는 «못 접어서» 가 아니라 **번들 경계** 다:
  //   catalog 는 노드 에이전트 번들에 실리는데(scripts/node-agent-allowed-modules.json) 정본이 사는
  //   org/tenancy/state 는 안 실린다 — import 하면 ops/state-dir 까지 딸려 들어간다(#2165: 간선 하나가
  //   11개를 끌었다). 접는 값보다 경계를 지키는 값이 커서 남긴다. 철자를 고칠 일이 생기면 **정본과 함께** 고쳐라.
  const registry = (process.env.LIVELY_TENANCY_MODE || "").trim().toLowerCase() === "registry";
  const tpl = process.env.LIVELY_TENANT_ROOT_TEMPLATE
    || (registry ? path.join(os.homedir(), "lively", "workspaces", "{slug}") : "");
  if (!tpl || !tpl.includes("{slug}")) return null;
  const slug = tenantSlug();
  if (!slug) return null;
  //  ⚠ registry 의 primary 는 이름을 들고 와도 종전 경로다. 요청은 primary 를 이름 없이 넘기지만(org/tenant-middleware — 헤더 없음 ·
  //   'primary' = 컨텍스트 없이 통과), 정비 타이머는 워크스페이스마다 withTenant({ slug: "primary" }) 로 돈다(scheduler/tenant-fanout).
  //   그때 템플릿 자리를 주면 같은 primary 를 요청과 정비가 다른 폴더로 본다(#5082 실측 2026-10-29 — 정비가 다시 띄운 앱 AI 작업이
  //   종전 앱 폴더 /srv/lively/apps 가 아니라 ~/lively/workspaces/primary/apps 를 만들려다 실패했다).
  if (registry && slug === REGISTRY_PRIMARY_SLUG) return null;
  return tpl.replace("{slug}", slug);
}

/** 앱 폴더 자리의 키(#4671 ② · #4673) — 주소 `apps/<앱>/…` 의 첫 조각과 같은 말. */
export const APPS_ROOT_KEY = "apps";

/**
 * 지금 이 요청이 볼 수 있는 루트들. **호출 시점**에 만든다(위 머리말).
 *  apps(#4673) = 앱 폴더 원본 `<테넌트>/apps/<앱>/`(공유 폴더 옆, #4671 ②). 누가 볼 수 있나(그 앱에 동의한 구성원)는 여기서 정하지 않는다 —
 *   탐색기(terminal-files)와 주소 API(files/)가 files/file-access 로 가린다. 세션은 여기서 열지 않는다(session:false — 앱 에이전트 세션은 #4490).
 *   · 매니지드(테넌트 템플릿): `<테넌트>/apps` — 파일 작업 헬퍼 감옥이 이 경로를 붙인다(lvly-cloud #4689). 격리 op 도 같은 경로를 본다.
 *   · 셀프호스트: TERMINAL_ROOT_APPS(기본 ~/apps — 상민님 2026-10-15) · 중앙 박스 격리 멤버는 LIVELY_APPS_DIR(기본 /srv/lively/apps,
 *     deploy/linux/install-isolation.sh 가 공유 자리와 같은 그룹 · setgid 로 만든다).
 *   ⚠ 테넌트 템플릿 배포에선 LIVELY_APPS_DIR 을 보지 않는다 — 값 하나로 모든 워크스페이스가 같은 앱 폴더를 쓰게 되기 때문이다.
 */
export function roots(): Root[] {
  const t = tenantRootBase();
  if (t) {
    return [
      { key: "shared", label: "공유 워크스페이스", base: path.join(t, "shared") },
      { key: "personal", label: "개인 폴더", base: path.join(t, "personal"), perUser: true },
      { key: APPS_ROOT_KEY, label: "앱 폴더", base: path.join(t, "apps"), isolatedBase: path.join(t, "apps"), session: false },
    ];
  }
  return [
    { key: "shared", label: "공유 워크스페이스", base: process.env.TERMINAL_ROOT_SHARED || path.join(os.homedir(), "workspace") },  // 폴백 = deploy 관례($HOME/workspace)
    { key: "personal", label: "개인 폴더", base: process.env.TERMINAL_ROOT_PERSONAL || path.join(os.homedir(), "box"), perUser: true },
    { key: APPS_ROOT_KEY, label: "앱 폴더", base: process.env.TERMINAL_ROOT_APPS || path.join(os.homedir(), "apps"),
      isolatedBase: process.env.LIVELY_APPS_DIR || "/srv/lively/apps", session: false },
  ];
}

// 공유 워크스페이스 루트 — 공유 빌드 캐시(#813)가 이 아래 `.cache` 로 산다.
//  그 디렉터리의 그룹·setgid 권한을 물려받아야 멤버별 격리 OS 유저(#524)들이 캐시를 함께 쓸 수 있다.
export function sharedRoot(): Root {
  const all = roots();
  return all.find((r) => r.key === "shared") ?? all[0]!;
}

// ── 하네스 플래그 카탈로그(보수적 화이트리스트) ──
export interface FlagDef { name: string; label: string; desc: string; type: "select" | "bool" | "text"; choices?: string[]; default?: string; }
// 이 하네스를 **누구의 모델로 부르나**(#1758 홈 입력창 제공자 선택). 사람은 'Claude Code' 보다 'Anthropic' 을 먼저 떠올린다 —
//  화면은 제공자를 고르게 하고, 그 선택이 곧 어떤 CLI 가 뜨는지를 정한다(앤트로픽=클로드 코드 · 오픈AI=코덱스 ·
//  제미나이=안티그래비티 · xAI=그록 빌드 · 그 밖=오픈코드). 매핑을 화면에 두지 않고 여기 표에 두는 이유는 소비자가
//  셋이기 때문이다(홈 입력창 · 프로젝트 '클로드로 실행' · 세션 대화창) — 세 곳에 같은 if 를 쓰면 한쪽만 고쳐진다.
export interface HarnessProvider { id: string; label: string }
/**
 * (#5058) 세션 플래그 묶음에 싣는 «오토모드» 표식 — 값 "1". 화면의 선택지(FlagDef)가 아니라 **세션이 어떤 권한으로 떴나**를 적는 칸이라
 *  flags 와 같은 자리(@box_flags)에 남는다 — 그래서 복원·복제·다른 AI 로 넘기기가 따로 배선 없이 같은 권한으로 다시 뜬다.
 *  createSession 이 이걸 보고 그 하네스의 autoModeArgv 를(없으면 autoApproveFlag 를) 붙인다.
 */
export const AUTO_MODE_FLAG = "@auto_mode";
export interface Harness {
  key: string; label: string; bin: string; provider: HarnessProvider; autoApproveFlag?: string; flags: FlagDef[];
  /**
   * (#5058) 그 하네스의 **오토모드** — 승인을 하네스가 스스로 검토해 넘기되 샌드박스·안전장치는 남는 자리. autoApproveFlag(전부 건너뜀)보다 한 칸 아래다.
   *  없으면 오토모드를 청한 세션은 autoApproveFlag 로 뜬다(«오토모드 이상»). 실측 근거는 각 행 주석.
   */
  autoModeArgv?: string[];
  /**
   * (#5321) 그 하네스의 **확인 후 실행**을 argv 로 못 박는다 — 세션 표식 @auto_mode="0" 일 때 붙인다.
   *  표식이 없으면(복원·구 호출자) 종전대로 아무것도 안 붙여 하네스의 기기 설정을 따른다.
   *  왜 필요한가: 기기 설정이 하네스마다 따로 논다(실측 2026-11-04 맥미니 — ~/.claude settings defaultMode=auto 라 Claude 는
   *  묻지 않고, ~/.codex config approvals_reviewer=user 라 Codex 는 명령마다 물었다). 화면의 「실행 승인」 값이 곧 실제 동작이
   *  되려면 세 칸(확인·오토·자동) 모두 argv 로 말해야 한다.
   */
  askModeArgv?: string[];
  /** 모델마다 허용 추론강도가 다를 때 UI가 잘못된 조합을 만들지 않게 하는 표. 미지정 모델은 --effort 전체 선택지를 쓴다. */
  effortsByModel?: Record<string, string[]>;
  /**
   * 그 회사가 **없앤 모델** → 대신 쓰라고 정한 모델(#6830). 없앤 이름은 --model 선택지에서 뺀다 — 무인 실행은 그것만으로 기본값을 쓴다(automationFlags).
   *  그런데 저장해 둔 세션 설정(세션 복제 · 상시 세션 · 프로젝트의 실행 기본값)과 지난 대화에는 그 이름이 남아 있다. 그 이름으로 세션을
   *  만들거나 그 모델로 끝난 대화를 이어 열면 대신할 모델로 연다(harness-models currentModel). 표에 없으면 «허용 목록에 없습니다» 로
   *  세션이 열리지 않는다. 에이전트 설정과 위탁에 적힌 이름도 바꾼다(movedModel).
   */
  movedModels?: Record<string, string>;
  // #1516 런처 안내의 하네스별 부분(harnessFailNotice 가 읽는다 — 문구를 그 함수에 하드코딩하지 않는다).
  //  · loginCmd: 비정상 종료의 주원인이 '자격 만료'이고 **셸에서 한 줄로** 복구되는 하네스(codex)만. 있으면
  //    안내가 재시작 대신 이 명령을 준다.
  //  · failHint: 재시작 안내(`<bin>` 입력) 뒤에 덧붙일 줄들. 하네스마다 로그인 절차가 달라서 있는 값.
  //  · loginNote: 로그인 이야기로 보이지 않지만 로그인이 끊겼을 때도 나오는 원문을 짚는 말.
  //  · lentAs: 중앙의 로그인을 내 컴퓨터의 격리 실행에 빌려주는 AI(ai-accounts/guest-login)의 계정 이름. 거기서는 loginCmd·failHint 를 주지 않는다.
  loginCmd?: string;
  loginNote?: string;
  lentAs?: string;
  failHint?: string[];
  /** 온보딩 «AI 잇기»(#1879)가 그 사람에게 **그대로 보여 주는** 로그인 절차. 하네스마다 완전히 다르다(실측 2026-08-26):
   *   claude `claude auth login` · codex `codex login` · grok `grok login --device-auth`
   *   · antigravity 는 **로그인 명령이 없다** — `agy` 를 켜면 하네스가 인증을 띄운다(원격이면 주소+코드).
   *  ⚠ 없는 명령을 지어내지 않는다. 온보딩 첫 화면의 틀린 한 줄은 가입 직후 그 자리에서 들통난다
   *   (harnessLoginArgv 머리말과 같은 교리). 여기 채우기 전에 그 CLI 의 --help 를 실제로 읽는다. */
  loginSteps?: string[];
  // 이어받기(#1711) — '이어서 열기'(복원)가 **같은 대화를 이어서** 열게 하는 argv 조각.
  //  id 를 주면 그 대화, 없으면 '가장 최근 대화 또는 피커'. 하네스마다 수단이 완전히 다르다(실측 2026-08-14):
  //   claude `--resume <uuid>` / `--resume`(피커) · codex **서브커맨드** `resume <id>` / `resume --last`
  //   · opencode `--session <id>` / `--continue` · antigravity `--conversation <id>` / `--continue`
  //  ⚠ 반환 argv 는 bin **바로 뒤**에 붙는다 — codex 는 플래그가 아니라 서브커맨드라 그 위치가 계약이다
  //   (`codex resume <id> --model x` 는 유효하다 — resume 이 --model 을 받는 것을 --help 로 확인했다).
  //  ⚠ 종전엔 이 로직이 sessions.ts 에 `harness.key === "claude"` 로 박혀 있어, **claude 아닌 세션은 복원해도
  //   늘 새 대화로 시작**했다(2026-08-14 상민님 신고: antigravity 세션을 /exit 로 닫고 이어 열면 대화가 없다).
  resumeArgv?: (id?: string) => string[];
  // 복제(#4135, 원준 2026-09-27) — **그 대화를 아는 새 대화**로 여는 argv 조각. 이어받기(resumeArgv)와 다른 점은 하나다:
  //  하네스가 **새 대화 id** 를 만들고 원래 대화 파일에는 한 줄도 쓰지 않는다. 그래서 원래 세션이 살아서 일하는 중에도
  //  안전하다(같은 대화 파일에 하네스가 둘 붙지 않는다 — #3891 이 막으려던 바로 그 상태).
  //  실측 2026-09-27(이 표를 채우기 전에 두 CLI 를 실제로 돌렸다):
  //   · claude 2.1.283 `--resume <uuid> --fork-session` — 새 session_id 가 나오고, 원래 jsonl 의 줄 수·md5 가 그대로였다.
  //     새 대화는 원래 대화의 낱말을 기억했다.
  //   · codex-cli 0.157.1 **서브커맨드** `fork <id>` — `codex fork [OPTIONS] [SESSION_ID] [PROMPT]`. resume 과 같은
  //     옵션(-m·-c·--dangerously-bypass-approvals-and-sandbox)을 받는다(--help 확인).
  //  ⚠ 반환 argv 는 resumeArgv 처럼 bin **바로 뒤**에 붙는다(codex 는 서브커맨드라 그 위치가 계약이다).
  //  ⚠ **실증한 하네스에만 둔다.** 없는 하네스는 복제를 거절한다(라우트가 409) — 없는 플래그를 지어내 넘기면 하네스가
  //   뜨자마자 죽거나, 더 나쁘게는 플래그를 무시하고 **같은 대화를 그대로 이어** 원래 세션과 한 파일을 같이 쓴다.
  forkArgv?: (id: string) => string[];
  // 이어 열거나 복제할 때 «지금 이 폴더에서» 를 뜻하는 인자(#6704). 코덱스는 대화에 적힌 폴더로 돌아간다 — 다른 컴퓨터에서 옮겨 온
  //  대화면 그 폴더가 없어 훅 · MCP · 셸이 하나도 뜨지 않고, 친 말도 처리하지 못한다(실측 2026-12-22, codex 0.178.0). 판은 이미 제 폴더에서 뜬다.
  hereArgv?: string[];
  // 이미 떠 있는 세션의 모델·추론강도를 바꾸는 **타이핑 한 줄**(#1758 세션 대화창). 세션은 이미 argv 로 떴으므로
  //  플래그로는 못 바꾼다 — 사람이 터미널에서 치는 것과 같은 슬래시 명령을 주입하는 수밖에 없다(POST …/runtime).
  //  ⚠ **인자를 받는 명령이 실증된 하네스에만 둔다.** opencode 의 `/model` 은 고르는 팝업이라 인자를 안 받고, antigravity 는
  //   슬래시로 바꾸는 경로가 확인되지 않았다. 없는 하네스도 화면 선택기는 보이되, 같은 프로세스에 거짓 명령을 넣지 않고
  //   같은 작업 자리의 새 프로세스로 맥락을 넘긴다(session-chat.ts handoff).
  //   codex 는 0.157 무렵까지 팝업뿐이었으나 0.166 은 인자를 받는다(#5332 실측 — 아래 codex 행).
  //  both — 두 축을 **한 줄**로 바꾸는 명령(있으면 둘을 함께 바꿀 때 이것 하나만 친다). codex 의 `/model <모델>` 은 추론강도를
  //   그 모델의 기본으로 되돌리므로, 화면은 모델을 바꿀 때 지금 강도를 함께 실어 이 한 줄로 보낸다(#5332 실측).
  runtimeCmd?: { model?: (v: string) => string; effort?: (v: string) => string; both?: (model: string, effort: string) => string };
  // TUI 로 띄울 때 **늘** 붙이는 인자(#5332). 이어 열기·복제 서브커맨드 뒤에 붙는다(codex `resume`/`fork` 도 같은 옵션을 받는다 — --help 확인).
  //  로그인 세션(pane 이 셸)에는 붙지 않는다 — 그 길은 이 cmd 를 실행하지 않는다.
  tuiArgv?: string[];
  // TUI 로 띄울 때 붙이되 **그 판이 아는 경우에만** 붙이는 인자(#5332). 런처가 세션이 도는 기계에서 `<bin> --help` 를 보고
  //  그 낱말이 있으면 argv 끝에 붙인다(harnessLaunchArgv · LAUNCH_PROBE). 판을 게이트웨이에서 미리 알 길이 없어서다 —
  //  세션 컨테이너·노드마다 설치본이 다르고, 모르는 인자를 주면 하네스가 기동하자마자 죽는다(codex 0.155 이하에 `--no-daemon`).
  tuiProbeArgv?: string[];
  // 터미널 입력칸에 **치던 글을 잠깐 치워 두는 키**(원준 2026-10-10: «메시지를 치다가 모델이나 effort 를 바꾸면 제대로 안 돼 …
  //  치던 내용은 유지된 채로 바꾸고 싶다»). runtimeCmd 는 입력칸에 한 줄을 쳐서 제출하므로, 사람이 치던 글이 있으면 그 뒤에
  //  `/model …` 이 붙어 한 덩어리로 나갔다. 이 키를 명령 **앞에** 붙여 보내면 하네스가 치던 글을 치워 두었다가 명령이
  //  끝난 뒤 제자리에 돌려놓는다. 입력칸이 비어 있으면 아무 일도 없다. 대화 런타임(pane 이 셸)에는 붙이지 않는다.
  runtimeDraftStash?: string;
}
// 이어받기 대화 id 형식 — 하네스가 만든 값이라 제각각이다(claude·agy=UUID · opencode=`ses_…`).
//  ⚠ `_` 를 허용한다: 종전 정규식(sessions.ts)엔 없어서 opencode 세션 id 가 형식 오류로 400 이 날 자리였다(#1711).
//  셸 인젝션 표면은 없다(argv 로만 전달) — 이 검증은 하네스에 쓰레기 값을 넘기지 않기 위한 것이다.
export const RESUME_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/**
 * #6120 — Cursor CLI 의 실행 파일 이름. `agent` 가 아니라 **`cursor-agent`** 다.
 *  왜: `agent` 는 Grok Build 설치기도 `ln -sf` 로 제 것으로 덮는 이름이라(맥미니 실측 `agent --version` → `grok 1.0.60`),
 *   그 이름으로 찾고 띄우면 Cursor 가 없는 PC 를 «Cursor 있음» 으로 보고하고 Cursor 세션 자리에 Grok 이 뜬다.
 *   `cursor-agent` 는 Cursor 가 까는 모든 길에 있다 — 공식 설치기(POSIX · Windows 둘 다 두 이름) · Homebrew cask cursor-cli
 *   (이 이름 **만** 만든다 — 종전 `agent` 로는 감지조차 안 됐다) · 매니지드 세션 이미지 · deploy/install-harness-clis.sh.
 *   키트(harness-registry · lively CLI)는 #4927 부터 이 이름이다. Cursor 가 이 옛 이름을 설치기에서 빼면 설치기 감시(canary)가 알린다.
 */
export const CURSOR_BIN = "cursor-agent";

export const HARNESSES: Harness[] = [
  {
    key: "claude", label: "Claude Code", bin: "claude", provider: { id: "anthropic", label: "Anthropic" },
    autoApproveFlag: "--dangerously-skip-permissions",
    autoModeArgv: ["--permission-mode", "auto"],   // 실측(claude --help): --permission-mode choices acceptEdits·auto·bypassPermissions·manual·dontAsk·plan
    askModeArgv: ["--permission-mode", "manual"],   // (#5321) 실측(claude --help 2026-11-04) — 같은 choices 의 manual
    flags: [
      // desc 는 폼에서 드롭다운 아래 회색 캡션으로 붙는다 — '비우면 기본' 류는 빈 값 옵션 라벨('(자동)')이 이미 말하므로 두지 않는다(#1145).
      // 2026-08-24 Claude Code 2.1.241 --help 가 현행 별칭으로 fable·opus·sonnet 을 직접 안내한다.
      // haiku 는 빠른 기존 별칭으로 유지한다. 새 세션 기본은 opus(상민님 2026-10-23 «기본 모델 opus high로 해. 클로드의 경우.
      //  지금 fable이야.») — 종전엔 그때의 CLI 기본이던 fable 이었다.
      //  ⚠ 별칭 목록은 CLI 도움말을 실측해 맞춘다 — fable 이 빠져 있었다(원준님 2026-08-21 지적).
      //   실측(claude 2.1.238 `--help`): "Provide an alias for the latest model (e.g. 'fable', 'opus', or
      //   'sonnet') or a model's full name (e.g. 'claude-fable-5')." 목록에 없어도 터미널에서 `/model fable`
      //   로는 바뀌었기 때문에(이 박스 최근 대화 claude-fable-5 5,059줄) 폼만 모르고 있던 상태였다.
      { name: "--model", label: "모델", desc: "", type: "select", choices: ["", "fable", "opus", "sonnet", "haiku"], default: "opus" },
      // default(#3778) — 화면이 «AI 기본값» 이라는 알 수 없는 말 대신 **이 값을 골라 둔다**. CLI 자체의 기본은
      //  «auto»(모델에 맞춰 자동)라 사람이 읽을 숫자가 없다(실측 claude 2.1.266: "auto: Use the default effort
      //  level for your model"). 그래서 라이블리가 새 세션의 기본을 하나 정해 **화면에 보이는 그대로** 넘긴다.
      { name: "--effort", label: "추론강도(effort)", desc: "무거운 작업(부트스트랩·분류 등)은 xhigh 권장", type: "select", choices: ["", "low", "medium", "high", "xhigh", "max"], default: "high" },
    ],
    failHint: ["로그인이 필요하다고 나오면  claude auth login  을 입력하세요."], lentAs: "Claude",
    // 실측(claude 2.1.246 `claude auth --help`): login·logout·status 가 **셸 서브커맨드로** 있다. 종전 안내(TUI 안 `/login`)는
    //  #1516 당시 사실이었지만 지금은 낡았다 — 온보딩에서 TUI 를 거치게 하면 한 단계가 공짜로 늘어난다.
    loginSteps: ["터미널에  claude auth login  을 입력합니다", "열리는 창에서 Anthropic 계정으로 로그인합니다"],
    resumeArgv: (id) => (id ? ["--resume", id] : ["--resume"]),   // 인자 없는 --resume = 이 폴더의 대화 피커
    forkArgv: (id) => ["--resume", id, "--fork-session"],   // 새 대화 id 로 갈라 연다(원래 대화 파일은 그대로)
    // 실측(claude 2.1.234 번들): `/model <별칭|풀네임>` · `/effort <low|medium|high|xhigh|max|auto>` 둘 다 인자를 받는
    //  local 커맨드(effort 는 supportsNonInteractive) — 입력창에 한 줄로 쳐서 그 자리에서 바뀐다.
    runtimeCmd: { model: (v) => `/model ${v}`, effort: (v) => `/effort ${v}` },
    // 실측(claude 2.1.296, tmux): Ctrl+S = chat:stash. 치던 글 + `\x13/effort high` + Enter → «stashed» → 명령 실행 → 치던 글이
    //  입력칸에 그대로 돌아온다(«Draft restored»). 빈 입력칸에서도 명령만 실행된다.
    runtimeDraftStash: "\x13",
  },
  {
    key: "codex", label: "Codex", bin: "codex", provider: { id: "openai", label: "OpenAI" },
    // Codex CLI 0.154.0 --help 실측: 종전 --yolo 는 더 이상 인식하지 않는다.
    // 이 플래그는 승인과 샌드박스를 함께 끄므로, 홈의 「자동 승인」을 켠 세션에만 붙인다.
    autoApproveFlag: "--dangerously-bypass-approvals-and-sandbox",
    //  실측(codex-cli 0.164.0 --help): «Route approval requests through automatic review using the workspace-write sandbox».
    //   TUI 의 Shift+Tab 은 이게 아니다 — 기본 ↔ 계획(Plan) 모드 전환이다(권한은 /permissions).
    autoModeArgv: ["--approve-for-me"],
    //  (#5321) 확인 후 실행 — 승인 검토자를 사람으로 못 박는다(config.toml 의 approvals_reviewer 가 auto_review 여도 이 세션은 묻는다).
    //   실측(codex-cli 0.166.0): /status 가 «Approve for me» ↔ 기본을 이 키로 가른다.
    askModeArgv: ["-c", 'approvals_reviewer="user"'],
    // 2026-08-24 Codex CLI 0.149.1 기준 현행 카탈로그. gpt-5.5를 기본 표기로 남기면
    // 새 세션 화면에서 5.6 계열을 애초에 고를 수 없어, 실제 설치본보다 UI가 뒤처진다.
    // default 의 뜻(#3778 개정) — 새 세션 화면이 **이 값을 골라 둔다**(그리고 그대로 넘긴다). 종전엔 표기용이라
    //  화면이 «AI 기본값» 이라고만 적었는데, 그러면 무엇으로 열리는지 사람이 알 수가 없었다(원준 2026-09-09).
    //  ⚠ 낡은 문자열에 사용자가 묶이는 것은 여전히 막는다 — 화면은 이 값을 **기억에 저장하지 않는다**(사람이
    //   직접 고른 값만 저장). 그래서 codex 가 기본을 올려 이 줄을 고치면, 손대지 않은 사람은 그대로 따라온다.
    flags: [
      // 중앙 세션 이미지와 함께 갱신한다 — `codex debug models` 실측(0.172.0 2026-11-24 · 2026-12-06 gpt-6.2-sol · 0.180.0 2026-12-29).
      //  ⚠ 모델은 codex 를 올리지 않아도 OpenAI 서버가 새로 내려준다(0.172.0 그대로 6.2-sol 이 생겼다 — 맥미니 models_cache.json 실측).
      //   이 줄은 손으로 적는 표라 새 모델이 나올 때마다 뒤처진다(11-04 6.1 추가 → 11-06 중앙 0.157.1 이 몰라 뺌 → 11-24 다시 넣음 → 12-06 6.2).
      //  ⚠ 없어지기도 한다 — OpenAI 가 2026-12-02 에 고르는 목록에서 gpt-5.6-sol · gpt-5.6-terra 를 뺐고, ChatGPT 로그인으로 그 이름을 주면
      //   «The 'gpt-5.6-sol' model is not supported when using Codex with a ChatGPT account.» 로 곧바로 끝난다(실측 2026-12-29, 0.180.0 exec · TUI).
      //   그 이름이 AUTOMATION_DEFAULTS.codex 여서, ChatGPT 로그인으로 도는 무인 작업은 모델을 따로 정하지 않으면 모두 실패했다(#6830).
      //   뺀 이름은 아래 movedModels 에 적는다.
      { name: "--model", label: "모델", desc: "", type: "select", choices: ["", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-luna"], default: "gpt-6-sol" },
      // Codex CLI는 현재 launch-time reasoning effort를 config로 받는다. 일반 --effort 플래그가 아니라
      // session 생성기에서 별도 argv로 정규화한다. UI 계약은 다른 하네스와 동일하게 유지한다.
      { name: "--effort", label: "추론강도(effort)", desc: "", type: "select", choices: ["", "low", "medium", "high", "xhigh", "max", "ultra"], default: "medium" },
    ],
    effortsByModel: {   // `codex debug models` 의 supported_reasoning_levels(0.180.0 까지 같다)
      "gpt-6.2-sol": ["low", "medium", "high", "xhigh", "max", "ultra"],
      "gpt-6.1-terra": ["low", "medium", "high", "xhigh", "max", "ultra"],
      "gpt-6.1-sol": ["low", "medium", "high", "xhigh", "max", "ultra"],
      "gpt-6-sol": ["low", "medium", "high", "xhigh", "max", "ultra"],
      "gpt-6-luna": ["low", "medium", "high", "xhigh", "max"],
      "gpt-5.6-luna": ["low", "medium", "high", "xhigh", "max"],
    },
    // 대신할 모델은 OpenAI 가 정한 짝이다(learn.chatgpt.com/docs/models). 그 문서는 2026-12-23 부터 쓰던 대화도 옮긴다고 하지만 CLI 0.180.0 으로
    //  이어 연 대화는 옛 모델 그대로 매 턴 실패했다(실측 2026-12-29, resume · 터미널 화면). 그래서 이어 열 때도 우리가 바꾼다(sessions.ts).
    movedModels: { "gpt-5.6-sol": "gpt-6.2-sol", "gpt-5.6-terra": "gpt-6.1-terra" },
    // #5332 실측(codex-cli 0.166.0, tmux) — 떠 있는 세션에서 그 자리에서 바뀐다(새 세션으로 넘길 일이 아니다):
    //   `/model gpt-6.1-sol`                  → «Model changed to gpt-6.1-sol medium for this session only» (강도는 그 모델 기본으로 되돌아간다)
    //   `/model --reasoning=xhigh`            → 모델은 그대로 강도만
    //   `/model gpt-5.6-terra --reasoning=high` → 둘 다 한 줄로
    //   `/model gpt-5.4 high`                 → «Unexpected argument 'high'. Use '--reasoning=<level>'» (강도는 꼭 --reasoning=)
    //   턴이 도는 중에 쳐도 곧바로 바뀐다. 확인창은 없다(claude 의 #4772 와 다르다).
    //  ⚠ 치워 두기 키(runtimeDraftStash)는 **없다** — codex 입력칸엔 치워 두기가 없고, Ctrl+C 는 빈 입력칸이면 **codex 를 끈다**(실측).
    //   그래서 입력칸에 치던 글이 있으면 아웃박스가 명령을 넣지 않고 알린다(codex.ts composerState · session-outbox).
    runtimeCmd: {
      model: (v) => `/model ${v}`,
      effort: (v) => `/model --reasoning=${v}`,
      both: (m, e) => `/model ${m} --reasoning=${e}`,
    },
    // 코덱스의 전체 화면 터미널에서 도구 호출을 접는다(#6276). --no-alt-screen 이 있으면 접기 설정이 무시된다.
    // 끌기만으로 클립보드를 바꾸지 않는다. 복사를 누르면 코덱스 복사 키와 기존 OSC 52 경로를 쓴다.
    tuiArgv: ["-c", "tui.collapse_turn_details=true", "-c", "tui.copy_on_select=never"],
    // #5332 — **공유 백그라운드 서버(daemon)를 쓰지 않는다.** 0.156 부터 TUI 는 시작할 때 CODEX_HOME 마다 하나인 app-server
    //  daemon 에 붙고(없으면 띄운다), 그 daemon 은 **스스로 최신판으로 올라간다**(daemon-updater — 실측 2026-11-06 매니지드:
    //  이미지 핀은 0.157.1 인데 daemon 이 0.167.0 으로 올라감). 그러면 0.157.1 TUI 가 기능 설정이 다르다며 시작 창을 띄운다:
    //      Background server has incompatible feature settings
    //      This session requires api_key_model_discovery to be disabled
    //      1. Run without daemon this time / 2. Restart with these settings / › 3. Cancel
    //  첫 지시가 그 창 앞에서 멈추고(아웃박스 `sending` 고착 — 매니지드 실측), 2번은 같은 daemon 에 붙은 **다른 세션들의 일을 끊는다**.
    //  라이블리 세션은 각자 자기 TUI 가 자기 대화를 쥐는 전제라(codex-as-supervisor.ts 머리말 — daemon 을 안 쓰는 이유) 세션마다
    //  내장 app-server 로 띄운다: `--no-daemon` («Run without the shared background server, even if it is already running»).
    //  0.156.0 에 처음 생겼다(0.155.0 바이너리엔 없음 — 실측) → 그 아래 판에 주면 «unexpected argument» 로 즉사하므로 **판이 알 때만**.
    tuiProbeArgv: ["--no-daemon"],
    loginCmd: "codex logout && codex login --device-auth", lentAs: "ChatGPT",
    //  실측(2026-12-28, codex-cli 0.180.0) — 로그인이 서버에서 끊기면 «Failed to load cloud config bundle (workspace-managed policies)» 로 끝나 로그인 문제로 보이지 않는다.
    loginNote: "«Failed to load cloud config bundle» 이라고 나와도 로그인 문제일 수 있습니다.",
    // 온보딩은 만료 복구가 아니라 **첫 로그인**이라 logout 을 앞세우지 않는다(지울 자격이 없다).
    //  브라우저가 있는 자리는 `codex login` 이 알아서 창을 열고, 없으면 codex 가 device-auth 로 내려간다.
    loginSteps: ["터미널에  codex login  을 입력합니다", "열리는 창에서 ChatGPT 계정으로 로그인합니다",
      "창이 안 열리면  codex login --device-auth  로 주소와 일회용 코드를 받습니다"],
    resumeArgv: (id) => (id ? ["resume", id] : ["resume", "--last"]),   // 피커는 대화형이라 무인 복원엔 --last
    forkArgv: (id) => ["fork", id],   // 서브커맨드 — 그 대화를 새 대화로 갈라 연다
    hereArgv: ["--cd", "."],
  },
  {
    // #1519 로 배선(훅·MCP·자산)은 이미 붙어 있는데 **웹 세션 카탈로그에만** 빠져 있던 자리(#1695).
    // 2026-08-24 설치본 `opencode models` 실측의 기본 제공 모델. 계정별 추가 provider 모델은 이 목록에 없지만,
    // 적어도 설치 직후 누구나 쓸 수 있는 모델은 상단에서 고를 수 있게 한다. 선택 뒤에는 새 OpenCode 프로세스로 핸드오프된다.
    key: "opencode", label: "OpenCode", bin: "opencode", provider: { id: "other", label: "그 밖의 제공자" },
    autoApproveFlag: "--auto",   // 실측(1.18.x --help): 명시 deny 가 아닌 권한을 자동 승인
    flags: [
      { name: "--model", label: "모델", desc: "", type: "select", choices: ["", "opencode/big-pickle", "opencode/hy3-free", "opencode/mimo-v2.5-free", "opencode/muse-spark-1.2-contributor-free", "opencode/nemotron-3-ultra-free", "opencode/nemotron-3.5-lightning-free", "opencode/x-preview-f-free"] },
    ],
    // 셸에서 그대로 치는 명령은 **명령 줄**로 준다(복사해 붙여넣게) — claude 의 /login 은 TUI 안 입력이라 문장으로 둔다.
    failHint: ["로그인이 필요하다고 나오면 아래를 입력해 제공자를 고르세요:", "", "    opencode auth login"],
    resumeArgv: (id) => (id ? ["--session", id] : ["--continue"]),
  },
  {
    // #1689 로 배선 완료 → 이 카탈로그가 웹 세션(AI 세션 탭·프로젝트 화면)의 마지막 조각이다(#1695).
    //  bin 은 key 와 다르다(agy). 안내·재시작 문구를 key 로 만들면 없는 명령을 안내하게 된다(harnessFailNotice 참조).
    key: "antigravity", label: "Antigravity", bin: "agy", provider: { id: "google", label: "Google Gemini" },
    autoApproveFlag: "--dangerously-skip-permissions",   // 실측(agy 1.1.13 --help)
    // 모델은 `agy models` 실측 목록을 그대로 싣는다(2026-09-16 재실측: 3.8 계열이 생기고 3.5 계열은 목록에서 빠졌다).
    // 없어진 모델을 남기면 고르는 즉시 실패하고, 새 모델을 안 넣으면 화면이 설치본보다 뒤처진다 — 둘 다 목록으로 맞춘다.
    // codex 와 같은 이유로 빈 값(=하네스 기본)을 기본으로 두어 특정 문자열에 사용자를 묶지 않는다.
    flags: [
      { name: "--model", label: "모델", desc: "", type: "select", choices: ["", "gemini-3.8-flash-high", "gemini-3.8-flash-medium", "gemini-3.8-flash-low", "gemini-3.7-flash-high", "gemini-3.7-flash-medium", "gemini-3.7-flash-low", "gemini-3.6-flash-high", "gemini-3.6-flash-medium", "gemini-3.6-flash-low", "gemini-3.1-pro-high", "gemini-3.1-pro-low", "claude-sonnet-4-6", "claude-opus-4-6-thinking", "gpt-oss-120b-medium"] },
      { name: "--effort", label: "추론강도(effort)", desc: "", type: "select", choices: ["", "low", "medium", "high"], default: "medium" },   // claude 와 달리 3단계(실측)
    ],
    failHint: ["로그인이 필요하다고 나오면 화면에 뜨는 주소를 브라우저에서 열고, 함께 표시되는 코드를 입력하세요."],
    // ⚠ agy 에는 로그인 서브커맨드가 **없다**(실측 agy 1.1.13·1.1.x --help — install·update·plugin·models·agent·changelog뿐).
    //  그래서 절차의 1단계가 '하네스를 그냥 켠다' 이고, 인증은 하네스가 띄운다. 없는 `agy login` 을 안내하면
    //  사람은 command not found 를 보고 막힌다 — 이 표에서 지어내지 않는 이유가 그것이다.
    loginSteps: ["터미널에  agy  를 입력해 하네스를 켭니다", "하네스가 띄우는 안내대로 Google 계정으로 로그인합니다",
      "원격이라 창이 안 열리면 화면의 주소를 브라우저에서 열고 함께 뜨는 코드를 입력합니다"],
    // ⚠ id 없는 폴백(`--continue`)은 **가장 최근 대화**를 잡는데, agy 의 대화 저장(~/.gemini/antigravity-cli/brain/)은
    //  워크스페이스별이 아니라 **전역**이다(실측) → 세션을 여러 개 돌리면 남의 대화를 이어받을 수 있다.
    //  그래서 antigravity 는 id 복원이 정상 경로이고(어댑터가 conversationId 를 세션 id 로 보고한다 — 매핑 존재),
    //  폴백은 매핑이 없을 때의 차선이다.
    resumeArgv: (id) => (id ? ["--conversation", id] : ["--continue"]),
  },
  {
    key: "cursor", label: "Cursor", bin: CURSOR_BIN, provider: { id: "cursor", label: "Cursor" },   // #6120 — agent 아님(CURSOR_BIN 머리말)
    autoApproveFlag: "--force",      // Cursor 2026.11.19 --help: 명시적 거부를 제외하고 명령 자동 허용
    autoModeArgv: ["--auto-review"], // 같은 CLI 도움말: 안전한 도구는 자동 실행, 나머지는 질문
    flags: [{ name: "--model", label: "모델", desc: `${CURSOR_BIN} --list-models 에 나오는 모델 ID를 입력합니다`, type: "text" }],
    failHint: [`로그인이 필요하면 터미널에  ${CURSOR_BIN} login  을 입력하세요.`],
    loginSteps: [`터미널에  NO_OPEN_BROWSER=1 ${CURSOR_BIN} login  을 입력합니다`, "표시된 주소를 브라우저에서 열고 Cursor 계정으로 로그인합니다"],
    resumeArgv: (id) => (id ? [`--resume=${id}`] : ["--continue"]),
  },
  {
    // #1701 로 배선 완료(hook-file + config.toml 센티넬 + rules 주입) — 5번째 하네스.
    key: "grok", label: "Grok Build", bin: "grok", provider: { id: "xai", label: "xAI" },
    autoApproveFlag: "--always-approve",   // 실측(grok 1.0.3 --help; --yolo 는 별칭이지만 제품 표기가 always-approve)
    // 2026-08-24 Grok Build 1.0.5 `grok models` 실측: 사용 가능·기본 모델 모두 grok-4.6 하나다.
    // 더는 목록에 없는 4.5 를 남기면 선택 즉시 실패하므로 제거한다. 빈 값은 하네스 기본을 계속 따른다.
    flags: [
      { name: "--model", label: "모델", desc: "", type: "select", choices: ["", "grok-4.6"], default: "grok-4.6" },
      { name: "--effort", label: "추론강도(effort)", desc: "모델이 지원하는 단계만 적용됩니다", type: "select", choices: ["", "low", "medium", "high", "xhigh"] },
    ],
    failHint: ["로그인이 필요하다고 나오면 아래를 입력해 브라우저 없이 로그인하세요:", "", "    grok login --device-auth"],
    // 실측(grok 1.0.5 `grok login --help`): `--oauth`(브라우저) 와 `--device-auth`(별칭 --device-code, 헤드리스) 둘.
    //  ⚠ 이 loginSteps 는 **화면에서 끝내는 통로가 실패했을 때** 그 자리에 뿌려진다(#2477 — 대화창 관문·온보딩).
    //   그러니 여기서 «화면에서 하세요» 라고 하면 순환 안내가 된다 — 오직 터미널 절차만 적는다.
    //   원격(웹터미널)에서는 브라우저 콜백이 서버의 localhost 로 가서 안 닿으므로 device-auth 를 먼저 적는다.
    loginSteps: ["터미널에  grok login --device-auth  를 입력해 주소와 일회용 코드를 받습니다",
      "그 주소를 브라우저에서 열고 코드를 넣습니다",
      "X(xAI) 계정으로 로그인하면 끝납니다"],
    // 실측(grok 바이너리 도움말 문자열): `/model <모델id>  # Switch model` · `/effort <level>` 둘 다 인자를 받는다.
    runtimeCmd: { model: (v) => `/model ${v}`, effort: (v) => `/effort ${v}` },
    // 실측(#1701): `-r <id>` 는 세션 id(UUID) 재개, id 없으면 `-c` = 이 폴더의 최근 세션. 어댑터가 sessionId 를
    //  세션 매핑으로 보고하므로 id 복원이 정상 경로다(antigravity 와 같은 구조).
    resumeArgv: (id) => (id ? ["--resume", id] : ["--continue"]),
  },
  { key: "shell", label: "셸 (에이전트 없음)", bin: "", provider: { id: "none", label: "AI 없음" }, flags: [] },
];

/**
 * (#4970) 사람이 여는 새 세션의 기본 플래그 — 서버가 세션을 대신 열 때(리브 세션) 쓴다. 화면(run-picker flagDefault)이 골라 두는 값과 같다.
 *  규칙: 고르기(select) 플래그 가운데 default 가 자기 choices 안에 있는 것만. 선언이 없으면 싣지 않는다(그 AI 계정 설정 그대로).
 *  왜: 서버가 연 리브 세션은 flags 가 비어 그 계정의 CLI 기본으로 떴다 — 무엇으로 도는지 라이블리가 말할 수 없었다(새 세션 화면이 #3778 에서
 *   닫은 것과 같은 구멍). 사람이 보면서 하는 일이라 무인 자동화 기본(AUTOMATION_DEFAULTS)이 아니라 이 값이다.
 */
export function sessionFlagDefaults(harnessKey: string, list: readonly Harness[] = HARNESSES): Record<string, string> {
  const h = list.find((x) => x.key === harnessKey);
  const out: Record<string, string> = {};
  for (const f of h?.flags ?? []) {
    if (f.type !== "select" || !f.default) continue;
    if (f.choices && !f.choices.includes(f.default)) continue;
    out[f.name] = f.default;
  }
  //  그 모델이 받지 않는 강도는 싣지 않는다 — createSession 이 400 으로 거절하고 리브가 안 열린다(화면 effortChoices 와 같은 판단).
  //   사람이 고를 틈이 없는 세션이라 «강도 기본» 보다 «열리는 것» 이 먼저다.
  const allowed = out["--model"] ? h?.effortsByModel?.[out["--model"]] : undefined;
  if (out["--effort"] && allowed && !allowed.includes(out["--effort"])) delete out["--effort"];
  return out;
}

// ── 리브 세션의 두 등급(#6080) ───────────────────────────────────────────────────────────
//
// 왜: 리브 세션은 #4970 부터 새 세션 화면 기본(claude opus/high)으로 떴다 — 품질 판단이 아니라 «무엇으로 도는지 보이게» 가
//  목적이었다(지식 liv-second-turn-effort-medium-vs-high-2026-10-26 «경위»). 리브가 온보딩에서 하는 일 가운데 그 값이
//  필요한 것은 **2턴 증류 세팅**(카테고리·레인 설계 — 이후 자동 증류 품질을 정한다) 하나다. 인사·현황 보고·앱 연결은
//  스킬 절차를 따르는 일이라 무인 자동화 수준(claude sonnet/high)이면 된다(원준님 결정 2026-12-11).
//  그래서 리브는 **대화 등급(chat)** 으로 뜨고, 2턴 지시를 넣을 때만 **증류 등급(distill = 새 세션 화면 기본)** 으로 올린다.
//
//  · 대화 등급은 하네스마다 «새 세션 기본 위에 덮을 값» 만 적는다. 없으면 두 등급이 같다(올릴 것도 없다).
//  · claude 만 나눈다. 모델 값이 하나뿐인 grok 은 나눌 이유가 없고, antigravity·opencode 는 떠 있는 채로 바꾸는 명령이 없다.
//  · codex 는 #6302 부터 나눴다가(대화 gpt-5.6-sol → 증류 gpt-6-sol) 2026-12-29 에 합쳤다(#6830). gpt-5.6-sol 이 없어져 대화 등급으로 연
//    세션이 첫 말부터 실패했고, 무인 자동화의 새 기본값(gpt-6.2-sol)을 대화 등급으로 두면 2턴에 오히려 옛 모델로 내려간다. 둘 다 새 세션 화면
//    기본(gpt-6-sol · medium)이다. 그 전에 gpt-5.6-sol 로 열어 둔 리브 세션은 2턴 직전에 그대로 올라간다(livDistillRaise).
//    종전엔 «codex 는 판에 따라 다시 열어야 바뀐다(#5332)» 고 나누지 않았다 — 그건 0.157.1 의 사정이다. 0.166.0 부터 `/model <모델>
//    --reasoning=<강도>` 가 그 자리에서 바뀌고(실측 · runtimeCmd 머리말) 중앙 세션 이미지는 0.172.0 이다. 그래서 스윕(second-turn-sweep)은
//    **그 세션의 판**을 보고(codex-runtime-switch.codexSwitchPlan) 그 명령을 아는 판에서만 올린다 — 모르는 판·옛 판은 종전대로 올리지
//    않고 2턴을 넣는다.
export const LIV_CHAT_OVERRIDES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  claude: { "--model": "sonnet", "--effort": "high" },
};
export type LivTier = "chat" | "distill";

/**
 * 리브 세션을 띄울 플래그 — distill 은 새 세션 화면 기본 그대로, chat 은 그 위에 LIV_CHAT_OVERRIDES 를 덮는다.
 *  덮는 값도 그 하네스의 choices·effortsByModel 로 거른다(낡은 값으로 세션 생성이 400 나면 리브가 안 열린다).
 */
export function livSessionFlags(harnessKey: string, tier: LivTier, list: readonly Harness[] = HARNESSES,
  overrides: Readonly<Record<string, Readonly<Record<string, string>>>> = LIV_CHAT_OVERRIDES): Record<string, string> {
  const out = sessionFlagDefaults(harnessKey, list);
  if (tier === "distill") return out;
  const h = list.find((x) => x.key === harnessKey);
  for (const [flag, v] of Object.entries(overrides[harnessKey] ?? {})) {
    const def = h?.flags.find((f) => f.name === flag);
    if (!def || def.type !== "select" || !v || (def.choices && !def.choices.includes(v))) continue;
    out[flag] = v;
  }
  const allowed = out["--model"] ? h?.effortsByModel?.[out["--model"]] : undefined;
  if (out["--effort"] && allowed && !allowed.includes(out["--effort"])) delete out["--effort"];
  return out;
}

/**
 * 2턴 직전에 떠 있는 리브 세션을 증류 등급으로 올릴 값 — 지금 세션 플래그(current)와 다른 축만.
 *  올릴 것이 없거나 그 하네스가 그 축을 떠 있는 채로 못 바꾸면(runtimeCmd 없음) 그 축은 뺀다. 순서는 모델 → 강도.
 *  ⚠ current 를 모르면(옛 세션 — 장부에 flags 없음) 올리지 않는다: #6080 이전에 연 리브 세션은 이미 증류 등급이다.
 */
export function livDistillRaise(harnessKey: string, current: Readonly<Record<string, string>> | null | undefined,
  list: readonly Harness[] = HARNESSES): Array<{ axis: "model" | "effort"; value: string }> {
  if (!current) return [];
  const h = list.find((x) => x.key === harnessKey);
  const want = livSessionFlags(harnessKey, "distill", list);
  const out: Array<{ axis: "model" | "effort"; value: string }> = [];
  for (const [axis, flag] of [["model", "--model"], ["effort", "--effort"]] as const) {
    const v = want[flag];
    if (!v || current[flag] === v || !h?.runtimeCmd?.[axis]) continue;
    out.push({ axis, value: v });
  }
  return out;
}

/**
 * 2턴 직전에 칠 명령 줄과 장부에 적을 값(set) — livDistillRaise 의 축을 그 하네스의 runtimeCmd 로 옮긴다.
 *  · 두 축을 한 줄로 바꾸는 명령(runtimeCmd.both — codex)이 있고 **모델을 올리면 그 한 줄**만 친다. codex 는 `/model <모델>` 만 치면
 *    강도가 그 모델의 기본으로 되돌아가서(실측 0.166.0 — codex runtimeCmd 머리말) 강도가 같아 보여도 함께 적어야 한다(#6302).
 *  · 그 밖은 축마다 한 줄(claude `/model` · `/effort` — 종전 그대로).
 *  set 은 명령이 실제로 바꾸는 축 전부다(부르는 쪽이 넣은 뒤 장부에 적는다 — 복원이 바꾼 값으로 다시 뜨게).
 */
export function livDistillCommands(harnessKey: string, current: Readonly<Record<string, string>> | null | undefined,
  list: readonly Harness[] = HARNESSES): { cmds: string[]; set: Record<string, string> } {
  const raise = livDistillRaise(harnessKey, current, list);
  const h = list.find((x) => x.key === harnessKey);
  if (!raise.length || !h?.runtimeCmd) return { cmds: [], set: {} };
  const model = raise.find((r) => r.axis === "model")?.value;
  const effort = raise.find((r) => r.axis === "effort")?.value ?? (model ? livSessionFlags(harnessKey, "distill", list)["--effort"] : undefined);
  if (h.runtimeCmd.both && model && effort) return { cmds: [h.runtimeCmd.both(model, effort)], set: { "--model": model, "--effort": effort } };
  const cmds: string[] = [];
  const set: Record<string, string> = {};
  for (const r of raise) {
    cmds.push(h.runtimeCmd[r.axis]!(r.value));
    set[r.axis === "model" ? "--model" : "--effort"] = r.value;
  }
  return { cmds, set };
}

// ── 무인 자동화의 모델·추론강도 기본값(#4008) ─────────────────────────────────────────────
//
// 왜 별도 표인가: 위 `FlagDef.default` 는 **사람이 여는 새 세션 화면**의 기본값이다(claude=opus/high).
//  대화형은 사람이 옆에서 보고 있고 한 번에 한 질문이라 비싼 기본이 합리적이지만, 무인 배치는 성격이 정반대다 —
//  증류·분류·관리는 매 주기 수십 배치를 자동으로 접수하고 아무도 안 본다. 그 자리에 대화형 기본이 그대로
//  흘러들면서 실제로 사고가 났다(원준님 2026-09-16: «증류가 페이블로 돌아 토큰이 다 빨렸다»).
//
// ⚠ 사고의 구조는 «설정을 안 했다» 가 아니라 **«안 하면 무엇이 되는지 아무도 안 정했다»** 였다.
//  model 이 비면 headlessFlags 가 `--model` 을 통째로 생략했고, 그러면 그 계정의 CLI 기본 모델이 뜬다.
//  CLI 기본은 우리가 정하는 값이 아니라 **하네스가 올려 버리는 값**이라(claude 는 fable 로 올라갔다),
//  라이블리는 «비워 두면 싼 모델» 을 약속한 적이 없는데 사용자는 그렇게 읽는다. 그 어긋남을 여기서 닫는다.
//
// 값의 근거(codex·antigravity 는 2026-09-16 #4008 · claude 는 2026-10-28 · 각 CLI 실측 목록과 대조):
//  · claude      sonnet/high       — 2026-10-28 결정. #2467(8/31) 의 «증류는 소넷 고정 · effort high» 로 되돌렸다(#4008 에서 opus/low 였다).
//                                    별칭 `sonnet` = 최신 Sonnet.
//  · codex       gpt-6.2-sol/medium — 2026-12-29 에 gpt-5.6-sol 에서 바꿨다(#6830). OpenAI 가 gpt-5.6-sol 을 없애면서 대신 쓰라고 정한 모델이고,
//                                    등록 에이전트의 Codex 실행(agent-jobs/runner.ts codexScheduleArgv)이 이미 쓰는 값이다. Codex CLI 0.166.0 부터 안다.
//                                    ⚠ 이 이름도 언젠가 없어진다. 그때 이 값과 --model 선택지, movedModels 를 함께 고친다.
//  · antigravity gemini-3.8-flash-high — 이 하네스는 모델 이름에 강도가 박혀 있고(`-high`) --effort 도 따로 받는다.
//  · grok        grok-4.6/medium   — 지정 없음. `grok models` 에 모델이 하나뿐이라 그것 + 중간 강도로 둔다.
//
// ⚠ **하네스가 정해진 뒤에** 대입해야 한다. 이 값들은 하네스마다 문법이 달라서(opus 는 codex 에서 무의미),
//  하네스 해소 전에 flags 를 굳히면 harnessFlagArgs 가 choices 밖이라며 **조용히 버리고** 다시 CLI 기본으로
//  떨어진다 — 고치기 전과 똑같은 결말이다. 그래서 적용점은 enqueueHeadlessTask 안(하네스 해소 직후)이다.
export interface AutomationRun { model: string; effort: string }
export const AUTOMATION_DEFAULTS: Record<string, AutomationRun> = {
  claude: { model: "sonnet", effort: "high" },
  codex: { model: "gpt-6.2-sol", effort: "medium" },
  antigravity: { model: "gemini-3.8-flash-high", effort: "high" },
  grok: { model: "grok-4.6", effort: "medium" },
};

/** 그 하네스가 이 플래그로 받는 값인가(카탈로그 choices 가 정본). 빈 값은 '미지정'이라 false. */
function flagAccepts(harnessKey: string, flag: string, value: string): boolean {
  if (!value) return false;
  const def = HARNESSES.find((h) => h.key === harnessKey)?.flags.find((f) => f.name === flag);
  if (!def) return false;
  return !def.choices || def.choices.includes(value);
}

/**
 * 없앤 모델이면 대신할 모델, 아니면 그대로(순수, #6830) — 에이전트 설정과 위탁에 적힌 모델이 지난다. 그대로 두면 그 실행이 매번 실패한다.
 *  세션은 그 컴퓨터의 목록까지 보고 정한다(harness-models currentModel).
 */
export function movedModel(harnessKey: string, model: string): string {
  const moved = HARNESSES.find((h) => h.key === harnessKey)?.movedModels;
  return moved && Object.hasOwn(moved, model) ? moved[model]! : model;
}

/**
 * 무인 배치 한 건의 `--model`·`--effort` 를 확정한다(순수 — 엣지 표로 검증: catalog-automation.test).
 *
 *  축마다 따로 판정한다: ① 설정값이 이 하네스에서 유효하면 그것 ② 아니면 이 하네스의 자동화 기본값
 *  ③ 기본값조차 없는 하네스면 그 축을 생략(=CLI 기본, 종전 동작).
 *
 *  ⚠ ②가 이 함수의 요점이다. 종전엔 «유효하지 않으면 생략» 이라 **하네스가 바뀐 설정이 조용히 CLI 기본으로
 *   떨어졌다**(codex 로 로그인한 사람의 증류기에 model='sonnet' 이 남아 있는 상황 — 실제로 흔하다).
 *   생략은 안전해 보이지만 무인 배치에서는 **가장 비싼 모델로 도는 것**을 뜻한다.
 *  반환된 `dropped` 는 «설정한 값이 이 하네스 것이 아니라 기본으로 갈아탔다» 는 관측용 — 잡 요약에 실린다.
 */
export function automationFlags(
  harnessKey: string, want: { model?: string | null; effort?: string | null },
): { flags: Record<string, string>; dropped: string[] } {
  const base = AUTOMATION_DEFAULTS[harnessKey];
  const flags: Record<string, string> = {};
  const dropped: string[] = [];
  for (const [flag, raw, fallback] of [
    ["--model", want.model, base?.model] as const,
    ["--effort", want.effort, base?.effort] as const,
  ]) {
    const asked = String(raw ?? "").trim();
    if (flagAccepts(harnessKey, flag, asked)) { flags[flag] = asked; continue; }
    if (asked) dropped.push(`${flag}=${asked}`);
    if (fallback && flagAccepts(harnessKey, flag, fallback)) flags[flag] = fallback;
  }
  return { flags, dropped };
}

export interface SessionInfo {
  kind?: SessionKind;
  creationOrigin?: import("../sessions/session-creation.js").SessionCreationOrigin;
  /**
   * 이 세션이 **세션 신원(훅·MCP 토큰)을 갖고 있나** — 노드가 자기 자리에서 보고 올린다(#4135, 2026-09-28).
   *  true = 신원 파일이 있거나 pane env 에 실려 떴다 · false = 둘 다 없다(확답) · 없음 = 모른다(옛 번들 · 아직 못 물어봄).
   *  게이트웨이의 되채우기가 읽는다: «발급한 적은 있는데 그 컴퓨터에는 없다» 를 이 값으로만 알 수 있다
   *  (node-session-token-backfill.ts — 종전엔 발급 여부만 봐서, 파일이 사라진 세션에 다시 보내지 않았다).
   */
  hasSessionToken?: boolean;
  /**
   * 세션 표식(@box_runtime)의 원시값 — 없앤 대화 모드로 열린 채 남은 세션을 가른다(legacy-chat-session.ts).
   *  ⚠ **목록 행에 실려야** 뜻이 있다. 중간 객체까지만 오면 배달이 «표식 없음» 으로 읽어 멀쩡한 codex 세션을 막는다(실측 2026-09-26).
   */
  runtimeRaw?: string;
  id: string; label: string; harness: string; dir: string; autoApprove: boolean;
  owner: string; owned: boolean; created: number; attached: boolean;
  invites: string[]; // 초대된 멤버 id(@box_invites). 빈 배열 = 비공개(소유자만 보기·열기).
  flags: Record<string, string>; // 생성 시 적용된 하네스 플래그(@box_flags, 예: {"--model":"opus"}). 수정 팝업의 비활성 표시용.
  projectId?: number; // 프로젝트 세션이면 그 프로젝트 id(@box_project). 보드의 '내 세션' 칼럼 활성 판단용.
  /** 프로젝트가 없는 세션의 안내에 쓸 라이블리 실행 모드. DB에 기록된 생성 모드를 따른다. */
  livelyMode?: "normal" | "readonly" | "incognito";
  appId?: string; // 이 세션을 실행한 AppPackage. 일반 AI 세션은 undefined이고 셸이 ai-session builtin으로 해석한다.
  // #2170 — 이 세션을 **상시세션 keep-alive 가 만들었으면** 그 상시세션 id(@box_managed). 사람이 연 세션은 undefined.
  //  왜 있어야 하나(2026-08-27, 상민님 지적): 정리기(classifyManagedLive)가 "내가 만든 세션"을 **작업 폴더 문자열
  //   suffix** 로만 판정했다. 그러면 상시세션의 workspace_subpath 에 프로젝트 폴더(`project/<id>`)를 등록하는
  //   순간 그 폴더에서 일하던 **다른 멤버의 세션 전부**가 같은 suffix 로 잡힌다 — 프로젝트 폴더 세션은 전원에게
  //   보이고(canSeeSession) reapCentralSession 은 소유자를 안 물으므로, 2분마다 도는 keep-alive 가 1개만 남기고
  //   전부 죽인다. 이 표식이 그 판정을 **경로 우연의 일치**에서 **출처**로 바꾼다: 정리기는 자기가 박은 id 를
  //   가진 세션만 걷고, 표식 없는 세션은 무슨 폴더에 있든 절대 안 건드린다.
  managed?: string;
  // #2544 — false = 이 행은 **관측이 아니라 기억**이다: 매니지드 중계가 tmux 를 «못 본» 틱에 DB desired 행으로 채운 것.
  //  attached·agentState 는 기본값(오프라인)이고 restorable 도 아니다(«모른다» 를 «죽었다» 로 그리면 열기=복원이 잘못 발동한다).
  //  관측된 행(tmux 에서 읽은 것)은 이 필드가 없다.
  observed?: boolean;
  // 에이전트 실행 상태(#1015 E 에서 '오프라인' 한 칸에 섞여 있던 '셸로 빠짐'을 exited 로 분리):
  //  busy=스피너 관측(작업중) · waiting=화면에 사용자 선택/승인 대기(확인 필요) — 이 둘은 **접속 무관**.
  //   탭을 닫아도 AI 는 계속 일하고, waiting 은 사용자 결정을 기다리는 알림이라 회색으로 덮으면 놓친다.
  //  idle=탭에 열려 있고(attached>0) 안 바쁨 = '대기 중'
  //  offline=탭에 안 열려 있음(attached==0) 또는 원격 노드에 못 닿음(node/registry.ts 가 강제) = '오프라인'
  //   ⚠ busy·waiting 도 탭이 없으면 offline 이다(탭=온라인 규칙, 2026-07-23 상민님 확정). 탭이 붙어 있을 때만
  //    작업중·확인필요를 색으로 구분한다.
  //  exited=**AI 하네스가 끝나** 포그라운드가 셸(claude 로 만든 세션인데 AI 가 더 안 돈다 → 정리 대상)
  //  shell=**애초에 AI 없는 터미널 세션**(harness=shell). exited 와 뜻이 완전히 다르다 — 이건 그 세션의 정상
  //   상태이고 세션은 멀쩡히 살아 있다. 종전엔 둘을 함께 exited 로 줘서 카드가 '종료됨'으로 떴고, **살아 있는
  //   셸 세션이 죽은 것처럼** 보였다(고객사 A 실측: '종료됨' 3건이 전부 셸 세션이었다). #1059 감사 P1-①.
  agentState?: "busy" | "waiting" | "idle" | "exited" | "offline" | "shell";
  // #1059 — **접속 여부와 무관한 '지금 뭔가 돌고 있다'** 신호. agentState 는 attached==0 이면 busy 여도 offline 이
  //  되므로(탭=온라인 규칙), 그 값만 보면 **아무도 안 붙은 채 크론이 도는 세션을 '작업 중'으로 못 본다.**
  //  회수(F)의 '작업 중 제외' 판정은 이 값을 써야 한다 — 안 그러면 도는 세션이 회수된다.
  //  claude: 하네스 보고(#1221) 또는 pane 제목 스피너 관측 · 셸: pane 포그라운드가 셸이 아님(빌드·lively run 등).
  working?: boolean;
  // #1221 — **접속 여부와 무관한 '사람의 결정을 기다린다'** 신호. working 의 형제다. agentState 는 탭이 없으면
  //  waiting 을 offline 으로 덮어 회수(F)가 그 세션을 '아무 일도 없는 것'으로 본다 → **승인 대기 중인 세션을 죽여
  //  결정을 잃는다**(working 을 도입할 때 busy 만 구제하고 waiting 은 남겨 둔 구멍). 표시는 종전대로 탭이 있을 때만
  //  '확인 필요'로 색을 주고, 이 값은 회수 판정에만 쓴다.
  awaiting?: boolean;
  // #3894 — **working 의 출처**(회수 판정 전용). working 은 아래 둘의 합집합이라 그 값만으로는 «누가 작업 중이라고 말하나»
  //  를 못 가른다. 회수 상한(busy_idle_minutes)은 스스로 증명 못 하는 보호에만 걸리므로 그 구분이 필요하다.
  //  · harnessWorking — 하네스가 스스로 말한다(스피너·신선한 훅 busy 보고). 하네스 종류와 무관하게 잰다
  //    — 셸 세션 안에서 `lively run` 으로 도는 AI 는 agentState 가 shell 이어도 여기서는 참이다(phase.ts harnessReportsBusy).
  //  · paneWorking — pane 포그라운드가 셸이 아니라는 추정(shellWorking). 참이면 lastActive 는 그 추정이 밀어 올린 값이다.
  //  둘 다 없는 행(구 노드·관측 못 한 행)은 회수기가 agentState 로 짐작한다.
  harnessWorking?: boolean;
  paneWorking?: boolean;
  // #4502 — **턴은 끝났지만 하네스가 띄운 백그라운드 작업이 남았다**(화면: «✻ … done 5:50 PM · 1 shell still running»). 그 작업이
  //  끝나면 AI 가 스스로 이어 가므로 사람 눈엔 «아직 안 끝난 세션» 이다 — 사이드바 점(web/session-status.ts)만 이걸 작업 중으로 그린다.
  //  working 과 따로인 이유: working 은 «턴이 돈다» 이고 리브 2턴·대화창·회수·CP 유휴가 그 뜻으로 읽는다(phase.screenRunEffects).
  //  참일 때만 실린다(없음 = 거짓).
  background?: boolean;
  // #4695 T5 — 하네스가 **마지막으로 한 보고** 그대로(만료 무관 — @box_state). 하네스 종료 규칙(sessions/session-stop-rule.ts)이 «완료» 를 가르는
  //  재료다: 턴 끝(idle)에 실린 열린 백그라운드 작업 수(bg)·다음 예약 깨움(wake)·반복 예약 수(cron). AI 가 안 돌면(셸·꺼짐) 없다.
  //  ⚠ 이 칸이 없는 행(옛 세션 호스트·옛 노드가 만든 행)은 «모른다» 다 — 그 규칙은 그런 세션을 끄지 않는다.
  lastReport?: ReportedState;
  // #4695 T5 — 하네스를 끄기 전에 남긴 쪽지(보내지 않은 글·답을 기다리던 질문). **복원 가능 행에만** 실린다 — 대화창이 입력칸을 채우고
  //  질문을 다시 보여 주는 재료다(web/session-chat.ts). 살아 있는 행엔 없다(그때 쪽지는 지난 일이다).
  stopNote?: SessionStopNote;
  // #4783 — 이 판이 **왜 끝났나**(sessions/session-end.ts). **복원 가능 행**과 시작하지 못하고 셸만 남은 행(markLaunchFailed)에 실린다 — 화면이 «사람이 끝냄(지난 세션) · 시스템이 끔
  //  (끄기 직전 모습) · 고장(오류)» 을 가르는 재료다. 없음 = 모름(옛 판이거나 아직 확인 전) — 화면은 종전처럼 지난 세션으로 그린다.
  endNote?: SessionEndForRow;
  // #4783 후속 — 종료 규칙이 **마지막으로 관측한 실행 상태**(session-state.ts last_run_state). **복원 가능 행에만** 실린다 — endNote 가 비어도
  //  (세션이 끝낸 자리를 안 거치고 꺼짐) 화면이 «꺼질 때 무슨 상태였나» 를 그린다(working 끊김=고장 · asking=확인 필요). 없음 = 아직 관측 전.
  lastRun?: { at: number; run: "working" | "done" | "asking" | "bg" | "scheduled" };
  // 실시간 작업 요약(#req) — Claude Code 가 pane_title 에 써두는 '지금 하는 일' 요약(상태 글리프 제거). 없으면 빈 문자열 → 프론트가 label 로 폴백.
  title?: string;
  // #2197 — 사람이 **마지막으로 시킨 말**(훅 UserPromptSubmit 보고 → org_session_state.last_prompt, 300자 상한). 사이드바 세션 행
  //  둘째 줄의 정본. 없으면 undefined → 화면이 대화 꼬리 조회로 폴백(옛 훅·코덱스·셸 세션).
  lastPrompt?: string;
  // #6835 — 그 말을 시킨 때(epoch초, org_session_state.last_prompt_at). 홈 «최근 세션» 이 도는 세션을 «지금» 이 아니라 «시킨 때» 자리에 세운다
  //  (web/v2/recent-sess.ts). lastPrompt 가 없으면 이 값도 없다.
  lastPromptAt?: number;
  // 이름을 누가 지었나(org_session_state.label_source — human·agent·rule·id). 화면은 human 인 이름을 프로젝트명과 같아도 걷지 않는다.
  labelSource?: string;
  // 이 세션이 맡은 태스크 번호(execution_session.task_id — 세션 = 태스크, #4084). 세션 머리줄이 이름 뒤에 `#번호` 로 적는다.
  taskNo?: number;
  // 마지막 '작업(busy)' 시각(epoch초) — 클로드가 마지막으로 턴을 돌리고 있던(또는 끝낸) 때. 정렬·카드 시간 표시용.
  //  ⚠ '내가 열어본(브라우저 접속)' 시각은 섞지 않는다(#853) — 열어보기는 작업이 아니다.
  //  @box_last_busy(tmux 세션 옵션)로 영속 → 게이트웨이가 재기동해도 유지(tmux 서버가 더 오래 산다).
  lastActive?: number;
  // #1098 — 마지막으로 이 세션에 **탭이 붙은** 시각(epoch초, tmux `session_last_attached`). 한 번도 안 붙었으면 0.
  //  lastActive(마지막 작업) 와 비교해 '내가 시킨 작업이 끝났는데 아직 안 본' 세션을 프론트가 판정한다
  //  (lastActive > lastAttached = 마지막 열람 이후에 작업이 끝남). 값 자체는 예전부터 tmux 가 주고 있었는데 버리고 있었다.
  lastAttached?: number;
  // #1954 3차 — 마지막으로 이 세션 **화면을 보고 있던** 시각(epoch초, tmux `@box_last_seen`). 한 번도 안 봤으면 0.
  //  lastAttached 와 뜻이 겹쳐 보이지만 축이 다르다: 저건 '터미널이 붙은 순간'(탭 수명당 한 번)이고 이건
  //  '사람이 그 화면을 열어 두고 있다'(보는 동안 주기적으로 갱신). 새 셸이 탭 DOM 을 유지하면서 전자만으로는
  //  '봤다'를 표현할 수 없게 됐다 — tmux-exec.ts LIST_FMT 주석 참조.
  lastViewed?: number;
  // #1059 E — 복원 가능(restorable): tmux 에 없고 DB desired-state(org_session_state)에만 있는 세션(재부팅으로 죽었거나
  //  F reaper 가 회수). agentState 는 offline. 프론트가 이 배지를 보고 '열기=복원'(POST …/restore) 경로로 분기한다(attach 아님).
  restorable?: boolean;
  // #4065 — 관측엔 아직 없지만 **갓 만든** 세션(DB 행이 먼저 생기고, 매니지드에선 세션 호스트가 늦게 설 수 있다).
  //  restorable 이 아니다 — 목록은 이 행을 살아 있는 행(agentState idle)으로 내고, 화면은 터미널을 붙인다.
  //  만든 지 `sessions.SESSION_STARTING_GRACE_MS` 가 지나도 관측에 안 잡히면 종전대로 restorable 로 나간다.
  starting?: boolean;
  // #2022 — 이 행을 게이트웨이가 **노드 스냅샷에서 발견해** 적었나(그 컴퓨터에서 직접 띄운 세션).
  //  좌표를 모르므로 되살릴 수 없다 — 위 restorable 이 false 로 나가고, 화면은 '왜 못 되살리나'를 이 값으로 말할 수 있다.
  discovered?: boolean;
  // #1059 — restorable 이 **사용자 정상 종료**(/exit·logout, SessionEnd 훅 보고)로 생겼나. true=내가 종료('종료됨·대화 이어보기'),
  //  false=재부팅·강제kill·reaper 회수('복원 가능·중단됨'). 프론트가 라벨·버튼을 구분(둘 다 복원 경로는 동일).
  exitedByUser?: boolean;
  // #1851 — 휴지통에 있는 세션(소유자 자신의 표식, ISO 시각). 목록엔 그대로 실리되 새 셸은 사이드바에서 빼고 휴지통 화면에 그린다.
  //  완전 삭제(purged)된 세션은 이 목록에서 아예 빠진다.
  trashedAt?: string;
  trashedWith?: number;   // #1851 — 프로젝트를 통째로 버릴 때 함께 들어간 세션이면 그 프로젝트 id(따로 버린 것은 없음)
  // #1251 — **earlyoom(OS 보호장치)이 죽인** 세션. exitedByUser 와 배타다(사용자가 끝낸 게 아니라 당한 것).
  //  이걸 구분해 주지 않으면 사용자는 자기 세션이 왜 사라졌는지 모른 채 재부팅·자동회수와 같은 '중단됨'으로만 본다.
  //  ⚠ 관측 기반 **추정**이라, 확신이 서지 않으면 아예 안 붙인다(box-watch 의 매핑 조건 참조).
  oomKilled?: boolean;
  // #1719 세션 대화창 — 이 박스가 지금(또는 마지막으로) 돌린 **하네스 대화 id**(org_session_state.claude_session_id,
  //  work-flag 훅 보고·last-write-wins). 화면이 이 값으로 ① 로컬 트랜스크립트(/sessions/:id/transcript)를 잇고
  //  ② 중앙 세션 기록(v6/sessions 의 session_id 는 이 uuid 다)과 **같은 세션임을 알아 목록에서 한 장으로 접는다.**
  //  미보고면 없다(추측하지 않는다 — sessions.ts restore 의 picker 원칙과 같다).
  claudeSessionId?: string;
  // #1746 세션 대화창의 하네스 능력 요약(harness-io/adapter.ts chatIoCaps) — read=대화 파일을 화면으로 읽을 수 있나(파서 있음) ·
  //  answer=승인·거부·중단을 화면에서 대신 누를 수 있나(승인 키 실측 있음). 화면이 이걸로 버튼·안내를 **정직하게** 그린다(없는 능력의
  //  버튼을 두지 않는다 — 막다른 컨트롤 금지). 없으면(구 서버) 화면은 둘 다 있는 것으로 본다(종전 동작).
  chat?: { read: boolean; answer: boolean };
  // #1791 — 이 세션이 도는 노드(라이브 노드 스냅샷 행은 node/registry 가 채우고, **복원 가능 노드 세션 행**은
  //  listRestorableSessions 가 desired-state 의 node_id 로 채운다 — 이름·온라인 여부는 routes 가 레지스트리로 보강). 없으면 게이트웨이 박스.
  //  프론트는 이 값으로 &node= 를 릴레이한다(입장·삭제·복원 결과 열기).
  // platform(#6314) — 실행 노드 process.platform(win32/darwin/…). 세션 제목이 Windows 에서만 pane 을 빼는 근거.
  //  구 게이트웨이·자리표시자는 생략(화면은 노드 맵으로 채우거나 모를 때는 pane 규칙을 쓴다).
  /** settling — 막 끊겨 곧 다시 붙을 수 있다(#6909). 화면은 이 동안 «끊겼다» 고 하지 않는다. */
  node?: { id: string; name: string; online: boolean; settling?: true; platform?: string | null };
}
export interface PreparedAppSession {
  appId: string;
  token: string;
  gatewayUrl: string | null;
  assets: Array<{ path: string; body: string; mode: number }>;
}

export interface CreateInput {
  /** 새 대화에서 사람이 직접 고른 담당. 세션 권한은 만든 사람에게 그대로 둔다. */
  agentKey?: string;
  sessionSettings?: import("../agent-runtime/entry-settings.js").SessionPreferences;
  requestSettings?: import("../agent-runtime/entry-settings.js").RequestPreferences;
  /** 대화에서 선택한 자산의 이름. 서버가 배정한 실제 범위는 assetScope로만 전달한다. */
  sessionAssets?: Partial<Record<"skills" | "hooks" | "subagents" | "commands" | "apps" | "tools", string[]>>;
  creationOrigin?: import("../sessions/session-creation.js").SessionCreationOrigin;
  // #2162 — **이 세션을 누가·무엇을 위해 여나.** 필수다: 새 세션 경로를 만들며 종류를 잊으면 컴파일이 안 된다.
  //  종전엔 종류 신호가 서버(managed·loginFor·appId)와 훅(env)으로 갈라져 겹치지도 이어지지도 않았고,
  //  그래서 새 경로가 말없이 '사람 세션'이 돼 #1979 에서 두 번(이름짓기 헤드리스·위탁 워커) 샜다.
  //  실행 모드(readOnly·incognito)는 **직교 축**이니 여기 흡수하지 마라(읽기전용 위탁이 표현 불가해진다).
  kind: SessionKind;
  label: string; rootKey: string; subpath: string; harness: string; flags: Record<string, unknown>; autoApprove: boolean; invites?: unknown; projectId?: number; projectSrc?: "v6" | "org"; loginProfile?: boolean; resume?: string; readOnly?: boolean; incognito?: boolean;
  /** #6705 · #6706 — 다른 컴퓨터에서 옮겨 오거나 새 사양으로 다시 뜨는 세션의 시도와, 미리 잡아 둔 자리(terminal/local-seats.ts). 게이트웨이의 이동 처리만 싣는다. */
  seat?: { attempt: string; reservation: string };
  /** 예약을 지원하지 않는 자리로 이동한 경우에도 훅의 보고에 새 시도 번호가 필요하다. */
  reportAttempt?: string;
  /**
   * #4418 — `label` 의 **원래 출처**. 있던 세션을 잇는 길(복원 · 다른 AI 로 전환)만 싣는다 — 그 길은 저장된 이름을 `label` 로
   *  싣고 오는데, 출처가 없으면 «받아 온 이름 = 사람 것» 으로 읽혀 새 id 로 뜨는 순간 규칙 이름도 사람 이름으로 굳는다.
   *  새로 여는 세션은 비워 둔다(받아 온 이름은 사람 것 · 없으면 rule/id — session-label-source.openingLabelSource).
   */
  labelSource?: LabelSource;
  // #1291 v2 — 기록 범위(write cap)와 read 축소. 미지정이면 실행 폴더에서 파생한다(신규·복원이 같은 규칙).
  //  writeVis: 'open'|'audience'|'private' — 이 세션이 **사용자 승인 없이** 만들 수 있는 맥락의 최대 가시성.
  //  restrictRead: 프로젝트 세션을 owner∪invites 로 더 좁힌다(프로젝트 대상 안에서만 축소 가능).
  writeVis?: string;
  restrictRead?: boolean;
  // #1541 — 노드(멤버 PC) 세션: **그 PC 주인의 네이티브 클로드 설정을 그대로 쓴다**(CLAUDE_CONFIG_DIR 미주입).
  //  #1014 프로필 주입은 '여러 멤버가 한 OS 계정을 공유하는 게이트웨이 박스'의 신원 유출 방어인데, 본인 소유
  //  member 노드에선 그 전제가 없다 — 주입하면 텅 빈 프로필 dir 이 돼 MCP·훅·로그인이 전부 사라진 claude 가 뜬다
  //  (실측: /mcp "No MCP servers configured"). 게이트웨이가 "member 노드 && 생성자=노드 주인"일 때만 켠다 —
  //  노드측은 값을 믿고 따르기만 한다(정책 판단은 게이트웨이, 노드는 기계적 실행 — agent runOp 전제 그대로).
  hostProfile?: boolean;
  // #4135 — **게이트웨이가 미리 정한 세션 신원**(노드 세션 전용). createSession 은 노드에서 돌아 DB(토큰 민팅)를 못 쓴다 —
  //  그래서 노드 세션의 훅·MCP 가 키트를 깐 사람의 공유 토큰으로 나갔고, 게이트웨이의 owner 게이트가 그 세션을 «남의 것» 으로
  //  보아 프로젝트 문맥·업싱크·이름짓기가 전부 안 됐다(2026-09-25 맥미니 실측). 게이트웨이가 relay 전에 id 를 정하고 그 id 로
  //  토큰을 구워 함께 보낸다(node-session-preissue.ts) — 노드는 접두어·형식이 맞으면 값을 믿고 그대로 싣는다(hostProfile 과 같은
  //  규약: 정책은 게이트웨이, 노드는 기계적 실행). 중앙 경로엔 없다(createSession 이 스스로 굽는다). null 토큰 = 안 싣는다.
  //  secrets(#6811) — 만든 사람이 세션에 넣을 비밀값을 저장해 두었다. 노드는 DB 를 못 보므로 실어 보내고, 값은 세션이 떠서 스스로 받는다.
  preissued?: { id: string; hookToken: string | null; mcpToken: string | null; secrets?: boolean };
  /** 서버가 미리 발급한 이번 대화에만 적용한다. */
  assetScope?: import("../agent-runtime/session-asset-plan.js").SessionAssetScope;
  // #4694 — **같은 id 로 다시 띄운다**(복원 전용). 끊긴 세션을 새 id 가 아니라 그 id 그대로 되살려 주소·장부 행·이름·핀·소속·
  //  아웃박스가 그대로 이어지게 한다(종전엔 새 id + 옛 행 이정표 superseded_by — #2231·#2402·#3555·#3891 이 그 대가였다).
  //  preissued 와 다른 점: 접두어·형식이 안 맞으면 조용히 새 id 를 만들지 않고 **던진다**(부르는 쪽이 그 id 를 기대한다) ·
  //  실패 되돌림이 이 행을 지우지 않는다(이 호출 전부터 있던 복원 좌표다) · 지난 판의 «끝났다» 표식을 지운다(reviveSessionState) ·
  //  컨테이너는 늘 새 자리로 청한다(SessionEnsureRequest.fresh). 훅·MCP 토큰은 종전대로 이 id 로 다시 굽는다(옛 것은 mint 가 먼저 거둔다).
  //  ⚠ 부르는 쪽(routes.ts 복원)이 «그 id 의 tmux 가 없다» 를 확답받은 뒤에만 넘긴다.
  reuseId?: string;
  // #4684 — 새 id 복원일 때 **옛 세션 id**. 옛 세션에 붙어 있던 앱을 새 세션으로 넘기고(org_session_app) 그 앱 폴더를 새 컨테이너에
  //  붙인다. 같은 id 복원(reuseId)은 기록이 그 id 에 그대로 있어 필요 없다. 게이트웨이 능력(sessionAppFolders)이 없으면(노드) 무시한다.
  carryAppsFrom?: string;
  // 이 세션을 만든 **상시세션(org_managed_session)의 id**. ensureManagedSession 만 넘긴다(사람·라우트 경로엔 없다).
  //  · #1059 E — 값이 있으면 desired-state DB 미러를 만들지 않는다(keep-alive 가 그 영속을 소유).
  //  · #2170 — 그 id 를 `@box_managed` 로 세션에 **박는다**. 정리기가 "내가 만든 세션"을 판정하는 유일한 근거다
  //    (종전엔 작업 폴더 문자열 suffix 뿐이라, 상시세션의 workspace_subpath 를 프로젝트 폴더로 등록하면
  //     그 폴더의 **남의 세션 전부**가 고아로 잡혀 걷혔다 — SessionInfo.managed 주석 참조).
  //  ⚠ boolean 이 아니라 id 다. 종전 `managed?: boolean` 을 바꾼 것 — 참/거짓만으로는 "누구의 것인가"를 못 말한다.
  managed?: string;
  // #6782 — 이어받는 대화가 실제로 쓰던 모델(claude-opus-5-5 …). 세션 이동만 싣고 실행 인자에만 쓴다(harness-models.ts resumeModelArg). 저장하는
  //  flags 는 별칭 그대로다. 정확한 이름을 저장하면 그 세션은 다시 열 때마다 옛 모델에 묶인다. 이 칸을 모르는 옛 노드는 종전대로 별칭으로 뜬다.
  resumeModel?: string;
  // #1059 — claude UUID 를 모를 때 인자 없는 --resume 로 후보 picker 를 띄운다(restorable 복원. resume 과 배타 — resume 우선).
  resumePick?: boolean;
  // #4135 세션 복제 — **이 대화를 아는 새 대화**로 연다(값 = 원래 세션의 하네스 대화 id). resume·resumePick 과 배타(fork 우선).
  //  원래 대화는 건드리지 않는다 — 하네스가 새 대화 id 를 만든다(Harness.forkArgv 머리말). 그래서 carryConv 도 싣지 않는다:
  //  새 세션은 원래 대화를 «도는» 세션이 아니다(실으면 #3891 의 이어 붙이기 판정이 복제본을 원래 세션으로 착각한다).
  //  ⚠ 이 필드는 노드에 `create` 가 아니라 **`forkSession` op** 로만 실어 보낸다(session-fork.ts · node/protocol.ts) —
  //   이 필드를 모르는 옛 노드 번들이 `create` 로 받으면 조용히 무시하고 **빈 새 대화**를 열기 때문이다.
  fork?: string;
  // #3891 — **복원 전용**: 이 세션이 이어받는 대화. desired 행이 서는 **그 순간** 함께 적는다(createSession).
  //  복원 요청은 판(하네스)이 뜬 뒤 뒷정리 전에 끊길 수 있다(롤 SIGTERM 실측) — 그때도 이 세션이 태어날 때부터
  //  «그 대화를 도는 세션» 으로 찾아져야 다시 부른 복원이 새로 만들지 않고 이리로 잇는다(routes.ts restore · restore-adopt.ts).
  //  resume(argv)과 따로 둔다: picker 로 뜨는 복원도 매핑은 승계한다(routes.ts carryConvMapping 과 같은 값).
  carryConv?: { convId: string; transcriptPath?: string | null };
  /** #6704 — 옮겨 온 세션이다. 바깥에 쓰는 동작을 중앙에 적고 부른다(kit/hooks/effect-gate.mjs). 이동 드라이버만 싣는다. */
  trackEffects?: boolean;
  /** #6706 — 오래된 대화를 줄여서 열지 묻지 않고 그대로 이어 연다(RESUME_AS_IS_ENV). 라이블리가 넣은 말로 하던 일을 잇는 세션만 싣는다. 그 자리에는 고를 사람이
   *  없다. 이 칸을 모르는 옛 노드는 종전대로 묻는다. */
  resumeAsIs?: boolean;
  // #6053 — **복원 전용**: 이어받는(resume) codex 대화의 기록 파일 경로(그 세션 행의 transcript_path — 훅이 보고한 값).
  //  여럿이 쓰는 컴퓨터가 세션을 구성원별 CODEX_HOME 으로 띄우게 된 뒤(#6355), 그 전에 만든 대화의 기록은 그 컴퓨터의 기본
  //  codex 홈(~/.codex)에 남아 `codex resume <id>` 가 못 찾았다. 노드가 이 경로를 근거로 그 기록을 구성원 홈에 **복사**해 둔다
  //  (createSession · session-fork-copy.adoptHostCodexRollout). 값은 복원 라우트만 싣는다 — 그 세션 행의 주인을 확인한 자리다.
  //  사람의 요청 본문(sessionInputFromBody)에서는 읽지 않는다: 대화 id 만으로 남의 기록을 제 홈으로 가져오는 길이 되면 안 된다.
  resumeRollout?: string;
  // #1516 — 로그인 전용 세션: 이 하네스의 **로그인 명령**을 셸에서 돌린다(하네스 TUI 를 띄우지 않는다).
  //  자격이 만료된 상태에서 그 하네스로 세션을 열면 즉사해 로그인 자체가 불가능하기 때문(harnessLoginArgv 주석).
  //  harness 는 'shell' 로 보낸다 — 이 세션은 AI 세션이 아니라 로그인 절차용이다.
  loginFor?: string;
  // #4213 T11 — 수집 실행 세션(kind "collect"): 판이 하네스 대신 **그 실행의 러너**(`node <dir>/run.cjs <dir>`)를 돌린다.
  //  러너가 끝나면 판이 닫히고, 브로커가 컨테이너를 거둔다(하네스 종료 철거 #4696). 파일은 부르는 쪽이 먼저 써 둔다(collect-run.ts).
  //  kind "collect" 와 짝이다 — 둘 중 하나만 오면 createSession 이 거절한다(복원이 러너 없이 빈 셸을 띄우지 않게).
  collectRun?: { dir: string };
  // #1683 다크모드 — 이 세션을 만든 **브라우저 화면의 테마**(해석된 값: dark|light). pane env 로 내려보내
  //  안에서 도는 하네스·TUI 가 배경에 맞는 색을 고르게 한다(COLORFGBG·LIVELY_THEME — sessions.ts 참조).
  //  ⚠ 하네스 설정 파일(~/.claude/settings.json 의 theme 등)은 **건드리지 않는다** — 그건 사람의 설정이고
  //   킷이 보존하기로 한 키다(kit/adapters/*/uninstall.mjs). 우리는 터미널이 하는 표준 신호만 준다.
  theme?: "dark" | "light";
  // #1719 홈 입력창 — 첫 지시. 세션을 띄운 뒤 하네스 입력창이 뜨는 걸 **보고 나서** 주입한다(session-first-prompt.ts).
  //  생성 응답은 기다리지 않는다(주입은 백그라운드) — 화면은 세션 대화창으로 가서 대화 파일에 나타나는 걸 따라간다.
  initialPrompt?: string;
  // #3778 새 작업 창의 프로젝트 칸 — 사람이 **직접 지은** 새 프로젝트 이름. projectId 와 배타다:
  //  기존 프로젝트를 고르면 화면이 프로젝트 세션 라우트로 가므로 이 필드는 그때 오지 않는다.
  //  값이 있으면 first-prompt-project 가 껍데기 대신 **사람 이름 프로젝트**(name_source: human)를 만든다.
  projectName?: string;
  // #4084 세션 = 태스크 — 사람이 **태스크에서** 연 세션. 프로젝트 세션 라우트만 받는다(그 프로젝트 안의 태스크인지
  //  라우트가 확인한다). 관문(launchSession)이 프로젝트 소속을 쓴 **뒤에** execution_session.task_id 로 잇는다 —
  //  그래서 이 세션은 이름을 지어도 새 태스크를 만들지 않는다(v6/session-task.ts). 노드는 이 값을 쓰지 않는다(DB 없음).
  taskId?: number;
  // #4135 — 태스크 여러 개를 순서대로 맡겨 연 세션(taskId = 그 1번). 관문이 taskId 를 이은 뒤 이 순서를 목록에 싣는다.
  taskIds?: number[];
  // #1780 D4 — 이 세션을 **앱으로** 띄운다. 설정 시 createSession 이 grant 검사 → 앱 토큰 발급 →
  //  cwd와 분리된 private app runtime home에 토큰·앱 하네스 자산을 물질화하고
  //  pane env LIVELY_HOME=<private session_home>·LIVELY_APP_ID=<id> 를 주입한다. session_home은 cwd와 분리된다.
  appId?: string;
  // 게이트웨이가 정책·grant·DB를 확인해 준비한 원격 실행용 봉투. HTTP body에서는 받지 않고 내부 node relay만 사용한다.
  appSession?: PreparedAppSession;
}

// ── 세션 런처(#1516) — 하네스가 죽어도 세션은 산다 ──
//
// 결함: 세션은 `tmux new-session -d -s <id> … <하네스 바이너리>` 로 뜬다(격리 경로의 box-spawn 도 `exec "$@"`).
//  하네스가 **그 pane 의 유일한 프로세스**라 하네스가 종료되면 pane→window→**tmux 세션이 통째로 사라진다.**
//  claude 는 미인증이어도 TUI 로 로그인 화면을 띄워 세션이 살아 있지만(실측), codex 는 인증이 만료되면
//   `Error: Your access token could not be refreshed because your refresh token was already used.` 를
//   stderr 로 한 줄 뱉고 **exit 1** 로 즉사한다 → 사용자는 그 문구를 읽을 기회조차 없이 세션이 닫히고,
//   무엇을 해야 하는지도 알 수 없다(2026-08-04 상민님 신고 · 실측 재현).
//  ⚠ 서버가 미리 막을 수는 없다: `codex login status` 도 `codex doctor` 도 **만료된 토큰을 정상으로 보고**한다
//   (실측 — 각각 "Logged in using ChatGPT" exit 0 / "✓ auth is configured"). 실제 갱신을 시도해야만 알 수 있다.
//   그래서 사전 판정이 아니라 **사후 회복**(세션 보존 + 사람 말 안내)이 유일하게 옳은 자리다.
//
// 그래서 하네스를 이 런처로 감싼다:
//  · exit 0(사용자가 /exit 로 정상 종료) → **종전 그대로** 세션 종료(#1059 restorable 설계 보존 — 여기서
//    셸을 남기면 정상 종료가 '종료됨'으로 안 잡히고 회수·복원 흐름이 통째로 어긋난다).
//  · exit≠0(비정상) → 한국어 안내를 찍고 **로그인 셸로 폴백** → 세션이 살아남아 원문 에러가 화면에 그대로 남고,
//    사람이 그 자리에서 로그인·재실행을 할 수 있다. pane 포그라운드가 셸이 되므로 isAgentOffline(phase.ts)이
//    'exited'(종료됨)로 정확히 판정한다 — 기존 상태 모델과 정합. 포그라운드가 안 보이는 세션 컨테이너에서는
//    런처가 알린 기동 실패로 같은 값을 낸다(sessions/session-end.ts markLaunchFailed, #6999).
//
// ⚠ 인젝션 안전: 스크립트는 **고정 문자열**이고 하네스·플래그는 `sh -c '<고정>' <argv0> <안내> "$@"` 의
//  위치인자로만 들어간다(셸이 값을 해석하지 않는다). 문자열 보간으로 명령을 조립하지 말 것.
//
// ⚠⚠ `set -m`(job control) 은 취향이 아니라 이 런처의 **정확성 요건**이다 (#1535, 2026-08-05 실측).
//  래퍼를 씌운다는 것은 pane 에 프로세스를 하나 더 만든다는 뜻이고, job control 이 없으면 그 래퍼가
//  **pane tty 의 foreground 프로세스 그룹 리더로 눌러앉는다**. 그러면 하네스가 멀쩡히 돌고 있는데도
//  tmux 의 `#{pane_current_command}` 가 **`bash`** 로 나온다(macOS `/bin/sh` 의 실체가 bash).
//   실측 대조 — 같은 하네스를 같은 tmux 에 띄우고 pane_current_command 만 본 결과:
//     래퍼 없음(#1516 이전) → `2.1.220`(하네스) · 래퍼만 → `bash` · 래퍼+`set -m` → `2.1.220`
//  그 한 값이 아래 두 판정의 **유일한 입력**이라 둘 다 조용히 뒤집혔다:
//   · 웹터미널 stale 마우스 게이팅([[webterm-stale-mouse-mode-gating]] #1302) — '포그라운드가 셸이면 그
//     마우스 flag 는 죽은 앱의 잔재'로 오판 → 살아있는 앱의 마우스모드를 끄고(alt-screen 에서 휠이 화살표
//     키로 폴백 = #1535 사용자 신고 증상) `{t:'mr'}` 로 pane tty 에 DECRST 까지 써서 **tmux 가 아는
//     진실마저 파괴**했다. #1302 는 "Bash 툴 호출 중에도 foreground 는 안 바뀐다"를 실측 전제로 삼았는데,
//     #1516 의 래퍼가 그 전제를 깼다 — 게이팅의 잘못이 아니라 입력이 오염된 것이다.
//   · isAgentOffline(phase.ts) — SHELL_CMDS 에 `bash` 가 있으므로 살아있는 하네스가 '종료됨'으로 표시됐다.
//  `set -m` 이면 셸이 각 job 을 **새 프로세스 그룹**에 넣고 foreground job 에 tty 를 넘긴다 → 하네스가
//  자기 pgrp 리더 + tty foreground 가 되어 tmux 가 다시 하네스를 본다. 하네스가 끝나면 셸이 foreground 를
//  되찾으므로 위 두 판정은 **그때** 정확히 참이 된다 — 이 런처가 원래 의도한 정합 그대로다.
//  (비대화형 셸이라 job control 상태 메시지는 pane 에 찍히지 않는다 — 실측 확인.)
// 코덱스는 시작할 때 tmux의 mouse 옵션을 읽는다. 게이트웨이가 pane 생성 뒤에 켜기 전에
// 기본값(off)을 읽으면 마우스 추적을 끈 채 시작한다. 현재 pane의 세션에서 먼저 켠다.
const CODEX_TMUX_MOUSE_SETUP = 'if [ "$1" = codex ] && [ -n "${TMUX_PANE:-}" ]; then tmux set-option -t "$TMUX_PANE" mouse on >/dev/null 2>&1 || true; fi';

// 실행별 설정을 준비한 경우에만 이 판의 정리 절차를 붙인다. 재시도와 복구 셸은 유지한다.
export const HARNESS_EXIT = 'lively_finish() { exit "$1"; }';
const LAUNCH_SH = [
  'set -m',
  HARNESS_EXIT,
  'notice=$1; notfound=$2; shift 2',
  CODEX_TMUX_MOUSE_SETUP,
  '"$@"',
  'rc=$?',
  '[ "$rc" -eq 0 ] && lively_finish 0',
  // 127 = 명령을 못 찾음(셸 규약) — "하네스가 죽었다"와 원인·처방이 전혀 다르다(#1541 실측: GUI 가 구운 좁은
  //  PATH 로 노드가 떠서 pane 이 claude 를 못 찾음). 이 갈래만 다른 안내를 찍는다.
  'if [ "$rc" -eq 127 ]; then printf \'\\n%s\\n\' "$notfound"; else printf \'\\n%s\\n\' "$notice"; fi',
  'exec "${SHELL:-/bin/sh}" -il',
].join("\n");

// ── 하네스 종료 규칙 세션의 런처(#4695 T5 — 상민님 2026-10-15 ①②③) ──
//  위 런처는 비정상 종료(rc≠0)면 언제나 셸로 떨어진다. 하네스 종료 규칙(sessions/session-stop-rule.ts)을 따르는 세션은 «하네스가 끝나면
//  세션도 끝나고 컨테이너가 걷힌다» 가 전제라, 셸이 tmux 를 붙잡고 있으면 그 전제가 깨진다(예약 1GB 를 계속 잡는다). 그래서 갈래를 셋으로 나눈다:
//   ① 한동안 돌던 하네스가 죽었다(기동 20초 뒤) → 셸 없이 끝낸다. 장부 행은 남아 다시 열면 같은 대화로 이어진다.
//   ② 이어 열기(--resume <id> 등)가 기동 20초 안에 죽었다 → 이어 열기 인자를 빼고 **새 대화로 한 번 더** 띄운다.
//      없는 대화 id 로 열면 claude·codex·opencode 모두 종료코드 1 로 곧바로 끝난다(T2 #4692 §4 실측) — 그대로 두면 다시 열 때마다 죽는다.
//      로그인이 끊겨 죽은 것이면 바꾸지 않고 ③ 으로 간다(#6999 — login_lost).
//   ③ 새 대화로도 기동 20초 안에 죽었다(로그인 만료·실행 파일 없음 등) → 종전처럼 안내 + 셸을 남긴다. 사람이 원인을 읽고 고칠 자리다(#1516).
//      아무도 안 보면 하네스 종료 규칙이 «하네스가 끝나 셸만 남음(exited)» 으로 보고 완료와 같이 N분 뒤 끈다.
//  ⚠ 시계를 못 읽으면(date 가 없음) 종전 런처와 똑같이 군다 — 얼마나 돌았는지 모르면 ①(끝내기)도 ②(새 대화)도 고를 근거가 없다.
//  ⚠ 인젝션 안전은 위와 같다 — 고정 문자열이고 값은 위치인자로만 들어간다. 이어 열기 인자 수(nres)도 위치인자다(숫자가 아니면 0 으로 본다).
//  ⓘ 이어 열기 인자는 실행 파일 **바로 뒤**에 붙는다(createSession — codex 는 서브커맨드라 그 자리가 계약이다). 그래서 빼는 자리는 [2, 1+nres] 다.
//  ⓘ «20초» 는 LIVELY_LAUNCH_QUICK_SEC 로 바꿀 수 있다(시험·진단용 — 운영에선 안 둔다).
//  ★ #4783 — 하네스가 **스스로** 끝나면 종료코드를 게이트웨이에 알린다(report → POST …/sessions/:id/ended). 이 판이 왜 끝났나의 마지막 조각이다:
//   끄는 자리(하네스 종료 규칙·옛 회수·사람의 멈춤)는 게이트웨이가 스스로 적지만, 하네스가 제 발로 끝난 것은 이 런처만 안다 — 종료 훅은 claude 에만
//   확실하고(agy 는 훅 자체가 없다) 크래시·기동 실패는 훅이 안 뜬다. 0 = 사람이 끝냈다(/exit·Ctrl-D) · 0 이 아님 = 고장(③ 은 기동 실패).
//   · 129(SIGHUP)는 안 알린다 — tmux 가 판을 닫을 때 생기는 코드이고, 판을 닫은 자리가 이미 사유를 적었다(게이트웨이도 한 번 더 거른다).
//   · ⚠ 토큰은 **argv 에 안 싣는다**(ps 로 보인다) — curl 설정을 표준입력(-K -)으로 넘긴다. 값은 안전한 글자만 받는다(설정 문법을 못 깨게).
//   · 세션 토큰 파일(게이트웨이가 나중에 심은 정본 — harness-registry sessionTokenFile)이 있으면 그쪽, 없으면 env LIVELY_TOKEN.
//   · 실패해도 아무것도 막지 않는다(최대 두 번 · 3초) — 못 알리면 게이트웨이가 «사유 없이 사라짐» 을 확답으로 확인해 적는다(session-end-lost).
//   · 게이트웨이 주소·워크스페이스 머리글은 훅과 같은 출처다(kit/hooks/work-flag.mjs SCOPE_HDRS).
const LAUNCH_STOP_SH = [
  'set -m',
  HARNESS_EXIT,
  'notice=$1; notfound=$2; nres=$3; shift 3',
  CODEX_TMUX_MOUSE_SETUP,
  'case "$nres" in ""|*[!0-9]*) nres=0;; esac',
  'quick_sec=${LIVELY_LAUNCH_QUICK_SEC:-20}',
  'case "$quick_sec" in ""|*[!0-9]*) quick_sec=20;; esac',
  'clock() { date +%s 2>/dev/null || echo 0; }',
  //  기동 직후에 끝났나 — 시계가 없으면 «모른다»(2) 를 돌려 종전 동작으로 떨어진다.
  'early() { t1=$(clock); case "$t0$t1" in *[!0-9]*) return 2;; esac; [ "$t0" -gt 0 ] && [ "$t1" -ge "$t0" ] || return 2; [ $((t1 - t0)) -le "$quick_sec" ]; }',
  'report() {',
  '  [ "$1" -eq 129 ] && return 0',
  '  sid=${LIVELY_SESSION_ID:-}; case "$sid" in box-*) ;; *) return 0;; esac; case "$sid" in *[!A-Za-z0-9._-]*) return 0;; esac',
  '  command -v curl >/dev/null 2>&1 || return 0',
  '  tok=$(sed -n \'s/.*"hook"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p\' "$HOME/.lively/session-tokens/$sid.json" 2>/dev/null | head -n 1)',
  '  [ -n "$tok" ] || tok=${LIVELY_TOKEN:-}',
  '  case "$tok" in ""|*[!A-Za-z0-9._~+/=-]*) return 0;; esac',
  '  gw=${LIVELY_GATEWAY_URL:-}; [ -n "$gw" ] || gw=$(head -n 1 "$HOME/.lively/gateway-url" 2>/dev/null); [ -n "$gw" ] || gw=http://localhost:8080',
  '  case "$gw" in http://*|https://*) ;; *) return 0;; esac; case "$gw" in *[!A-Za-z0-9._:/-]*) return 0;; esac',
  '  ws=${LVLY_TENANT_SLUG:-}; case "$ws" in *[!A-Za-z0-9._-]*) ws=;; esac',
  '  st=${t0:-0}; case "$st" in ""|*[!0-9]*) st=0;; esac',
  '  rid=${LIVELY_SESSION_REPORT_ID:-}; case "$rid" in *[!0-9a-f]*) return 0;; esac',
  '  for _try in 1 2; do',
  '    { printf \'header = "authorization: Bearer %s"\\n\' "$tok"; printf \'header = "x-lively-session: %s"\\n\' "$sid";',
  '      [ -n "$rid" ] && printf \'header = "x-lively-session-report: %s"\\n\' "$rid"; [ -n "$ws" ] && printf \'header = "x-lively-workspace: %s"\\n\' "$ws"; } \\',
  '      | curl -fsS -m 3 -o /dev/null -K - -X POST -H \'content-type: application/json\' --data "{\\"code\\":$1,\\"quick\\":$2,\\"t0\\":$st}" "${gw%/}/api/ui/terminal/sessions/$sid/ended" >/dev/null 2>&1 && return 0',
  '    sleep 1',
  '  done',
  '  return 0',
  '}',
  //  로그인(또는 그것을 확인하는 서버 연결) 탓에 끝났나 — 이 판에 남은 글을 읽는다. 못 읽으면 «아니다» 로 봐 종전대로 군다. 잠깐 기다리는 것은 tmux 가 마지막 글을 그릴 틈이다.
  //   codex 0.180.0 실측(2026-12-29): «Failed to load cloud config bundle …» · «workspace routing discovery unauthorized (401)» · «Please log out and sign in again.»
  'login_lost() {',
  '  [ -n "${TMUX_PANE:-}" ] && command -v tmux >/dev/null 2>&1 || return 1',
  '  sleep 0.3 2>/dev/null || sleep 1',
  "  tmux capture-pane -p -J -t \"$TMUX_PANE\" 2>/dev/null | grep -Eqi 'cloud config|workspace routing|[(]401[)]|HTTP 401|401 Unauthorized|sign in again'",
  '}',
  't0=$(clock)',
  '"$@"',
  'rc=$?',
  '[ "$rc" -eq 0 ] && { report 0 0; lively_finish 0; }',
  'early; e=$?',
  //  ② 이어 열기가 곧바로 죽었다 → 이어 열기 인자를 빼고 새 대화로 한 번 더. 갈래는 **종료코드 1** 뿐이다 — 없는 대화 id 로 열면 claude·codex 가
  //   1 로 끝난다(T2 실측). 그 밖(127 실행 파일 없음 · 137 메모리 부족 강제 종료 · 143 신호)은 «대화를 못 찾았다» 가 아니다 — 새 대화로 열면
  //   대화 매핑이 고아가 되고 안내가 사실과 다르다(격리 리뷰). 그런 실패는 ③(안내 + 셸)으로 간다.
  //  #6999 — codex 는 로그인이 끊겨도 1 로 끝난다. 그때 새 대화로 바꾸면 그것도 죽고, 하던 대화만 화면에서 사라진다. 판에 남은 글로 가린다.
  'if [ "$e" -eq 0 ] && [ "$rc" -eq 1 ] && [ "$nres" -gt 0 ] && [ "$#" -gt "$nres" ] && ! login_lost; then',
  '  bin=$1; shift; n=$#; i=0',
  '  for a in "$@"; do i=$((i+1)); [ "$i" -gt "$nres" ] && set -- "$@" "$a"; done',
  '  shift "$n"',
  '  set -- "$bin" "$@"',
  '  printf \'\\n%s\\n\' "이어서 열 대화를 찾지 못해 새 대화로 시작합니다."',
  '  t0=$(clock)',
  '  "$@"',
  '  rc=$?',
  '  [ "$rc" -eq 0 ] && { report 0 0; lively_finish 0; }',
  '  early; e=$?',
  'fi',
  //  ① 한동안 돌던 하네스가 죽었다 → 셸 없이 끝낸다(tmux 가 끝나면 컨테이너도 걷힌다 — 다시 열면 이어진다).
  '[ "$e" -eq 1 ] && { report "$rc" 0; lively_finish "$rc"; }',
  //  ③ 기동하자마자 죽었다(또는 시계를 못 읽었다) → 원인을 읽고 고칠 수 있게 안내와 셸을 남긴다(종전 런처와 같다).
  'if [ "$rc" -eq 127 ]; then printf \'\\n%s\\n\' "$notfound"; else printf \'\\n%s\\n\' "$notice"; fi',
  //  #4783 — 기동 직후에 죽었으면 «기동 실패», 시계를 못 읽어 모르면 «비정상 종료» 로 알린다(어느 쪽이든 오류다). 안내를 먼저 찍고 알린다.
  'if [ "$e" -eq 0 ]; then report "$rc" 1; else report "$rc" 0; fi',
  'exec "${SHELL:-/bin/sh}" -il',
].join("\n");

/**
 * #4783 — 이 pane argv 가 **끝을 보고하는 런처**(LAUNCH_STOP_SH)인가. createSession 이 이 값으로 그 판에 «사유를 적는 판» 표식을 찍는다
 *  (session-state upsert end_mark). 런처를 문자열로 대조한다 — 하네스·모드·플랫폼 조건을 다시 쓰지 않는다(조건이 두 벌이 되면 갈린다).
 */
export function launchReportsEnd(argv: readonly string[]): boolean {
  return argv.length > 3 && argv[0] === "sh" && argv[1] === "-c" && argv[2] === LAUNCH_STOP_SH;
}

/** 하네스 종료 규칙을 따르는 하네스(카탈로그 키) — 런처 ①②③ 과 sessions/session-stop-rule.ts 가 같은 표를 본다. */
export const STOP_RULE_HARNESSES: ReadonlySet<string> = new Set(["claude", "codex", "antigravity"]);

// 비정상 종료 안내 — **비개발자가 그대로 따라 할 수 있는 한 줄**을 준다(원문 영문 에러는 위에 그대로 남는다).
//  codex 로그인은 `--device-auth` 가 정답이다: 웹터미널은 본질적으로 원격이라 기본 플로우가 띄우는
//  `http://localhost:1455`(서버의 localhost) 에 사용자 브라우저가 닿지 못한다. device-auth 는 주소+일회용 코드라
//  어느 브라우저에서든 된다(실측). 만료 케이스는 logout 이 선행돼야 한다 — codex 안내문("Please log out and
//  sign in again")과 같은 처방.
//
// ⚠ 문구는 **표(HARNESSES)에서 파생**한다(#1695). 종전엔 codex·claude 문장을 이 함수에 하드코딩하고 나머지는
//  `${harnessKey}` 로 폴백했는데, 그 폴백은 **key 를 실행 명령으로 안내**한다 — antigravity 는 bin 이 `agy` 라
//  "antigravity 를 입력하면 다시 시작합니다"가 되어 **없는 명령**을 시킨다(command not found → 사용자는 두 번 막힌다).
//  라벨 뒤 조사(이/가)도 라벨마다 갈리므로 문장을 `<라벨> — <서술>` 로 두어 하네스가 늘어도 한국어가 안 깨지게 한다.
//
// ⚠ 이어 열기로 띄운 판(opts.resumed)은 원인이 하나 더 있다 (#6053, 2026-12-21 원준님 실측): 그 대화의 기록이 **이 세션이 읽는
//  설정 폴더에 없으면** codex 는 «No saved session found with ID …» 로 곧바로 끝난다(종료코드 1). 종전 안내는 그 자리에서도
//  «로그인이 만료됐을 때 가장 흔합니다» 라고만 해서, 사람이 멀쩡한 로그인을 지우고 다시 했다(그래도 옛 대화는 안 열린다).
//  셸은 종료코드만 알고 원인을 모르므로 둘을 **구분하는 법**을 먼저 적는다 — 위 영문 메시지가 어느 쪽인지 사람이 읽는다.
//  하네스 종료 규칙 런처(LAUNCH_STOP_SH)는 그 경우 ② 가 새 대화로 다시 띄우므로 이 갈래가 필요 없다(그쪽엔 싣지 않는다).
//
// ⚠ 중앙의 로그인을 빌려 쓰는 자리(opts.lent — 내 컴퓨터의 격리 실행)에서는 로그아웃 · 로그인 명령을 주지 않는다 (#6999, 2026-12-28 상민님 실측):
//  거기서 로그아웃해도 끊긴 것은 중앙의 로그인이라 풀리지 않고, 그때는 중앙의 로그인까지 무효가 됐다. 중앙에 다시 로그인하면 서버가 새 로그인을 곧바로 보낸다.
//  빌린 것인지 거기서 직접 로그인한 것인지는 띄우기 전에 알 수 없어 두 길을 다 적는다. 환경설정의 [AI 계정]이 아니라 [가져오기]를 말하는 것은,
//  자료 정리용 로그인을 따로 해 둔 사람은 [AI 계정]의 [계정 바꾸기]로 중앙의 로그인을 바꿀 수 없어서다(web/v2/ai-account-pane mineRow).
//
// ⚠ 로그인이 끊기면 죽는 하네스(loginCmd — codex)는 세션 화면이 로그인 상태를 확인해 그 자리에서 로그인하게 한다(web/session-login-bar.ts). 그것이 첫 번째 할 일이고
//  명령은 그다음이다 — 명령을 치는 것은 개발자가 아닌 사람에게 너무 어렵다(2026-12-28 상민님).
//
// ⚠ 이어 열던 대화가 있으면(opts.resume) 다시 여는 명령에 그 번호를 싣는다 (#6999). `codex` 만 치면 새 대화가 열리고, 훅이 이 세션의 대화를 그것으로
//  바꿔 적어 하던 대화가 화면에서 사라진다(2026-12-29 상민님 — «대화가 초기화됐다»). 그 대화의 기록이 이 컴퓨터에 없어 죽은 것이면 같은 명령은 또 죽으므로,
//  새 대화로 시작하는 길도 늘 함께 적는다.
export function harnessFailNotice(harnessKey: string, opts: { resumed?: boolean; lent?: boolean; resume?: string } = {}): string {
  const line = "─".repeat(60);
  const h = HARNESSES.find((x) => x.key === harnessKey);
  const label = h?.label || harnessKey;
  const bin = h?.bin || harnessKey;   // 모르는 하네스·실행 파일이 빈 하네스면 key 로 폴백(빈 명령 줄을 안내하지 않는다)
  const again = opts.resume && RESUME_ID_RE.test(opts.resume) && h?.resumeArgv ? [bin, ...h.resumeArgv(opts.resume)].join(" ") : "";
  const resumed = opts.resumed
    ? [
      "위 메시지가 «No saved session found» 처럼 대화를 찾지 못했다는 내용이면 로그인 문제가 아닙니다 —",
      "이어서 열 대화의 기록이 이 컴퓨터에 없는 것입니다. 아래를 입력하면 새 대화로 시작합니다:",
      "",
      `    ${bin}`,
      "",
    ]
    : [];
  const anew = again ? [`대화를 찾지 못했다는 메시지가 나왔으면  ${bin}  만 입력하세요. 새 대화로 시작합니다.`] : [];
  const central = opts.lent && h?.lentAs
    ? [
      `이 세션은 중앙 컴퓨터에 해 둔 ${h.lentAs} 로그인을 씁니다. 여기서 로그아웃하거나 로그인하지 말고 중앙 컴퓨터에 다시 로그인하세요.`,
      `라이블리 화면의 [가져오기]에서 [중앙 컴퓨터]를 고르고 ${h.lentAs}를 누르세요. 연결됨으로 보이면 [계정 변경]을 눌러 같은 계정으로 로그인해도 됩니다.`,
      "로그인을 마치면 이 세션에도 적용됩니다.",
      "이 컴퓨터에 다른 계정으로 따로 로그인해 두었다면 환경설정의 [AI 계정]에 있는 [내 컴퓨터의 로그인]에서 로그아웃한 뒤 다시 로그인하세요.",
    ]
    : null;
  const body = h?.loginCmd
    ? [
      // 자격 만료가 주원인이고 셸 한 줄로 복구되는 하네스(codex) — 재시작보다 로그인이 먼저다.
      `${label} — 시작하지 못하고 종료됐습니다. 위 영문 메시지가 원인입니다.`,
      "",
      ...resumed,
      resumed.length ? "그 밖에는 로그인이 만료됐거나 끊겼을 때가 가장 흔합니다." : "로그인이 만료됐거나 끊겼을 때 가장 흔합니다.",
      ...(h.loginNote ? [h.loginNote] : []),
      "",
      `라이블리의 세션 화면 위쪽에 로그인 상태와 할 일이 나옵니다. 거기서 로그인하면 ${again ? "하던 대화를 이어서" : "이 세션을 다시"} 엽니다.`,
      ...(central
        ? [`이 세션은 중앙 컴퓨터에 해 둔 ${h.lentAs} 로그인을 씁니다. 여기에 로그인이나 로그아웃 명령을 입력하지 마세요.`]
        : ["", "명령으로 로그인하려면 아래 한 줄을 복사해 붙여넣고 Enter 를 누르세요:", "", `    ${h.loginCmd}`, "",
          "화면에 나오는 주소를 브라우저에서 열고 일회용 코드를 입력하면 로그인이 끝납니다."]),
      ...(again || central
        ? ["", `로그인한 뒤 명령으로 ${again ? "하던 대화를 열려면" : "다시 시작하려면"} 아래를 입력하세요:`, "", `    ${again || bin}`, ...(anew.length && !resumed.length ? ["", ...anew] : [])]
        : [`로그인한 뒤  ${bin}  를 입력하면 이 세션에서 그대로 이어서 쓸 수 있습니다.`]),
    ]
    : [
      `${label} — 예기치 않게 종료됐습니다. 위 메시지가 원인입니다.`,
      "",
      again ? "이 세션은 살아 있습니다. 아래를 입력하면 하던 대화를 다시 엽니다:" : "이 세션은 살아 있습니다. 아래를 입력하면 다시 시작합니다:",
      "",
      `    ${again || bin}`,
      ...(anew.length ? ["", ...anew] : []),
      ...(central ? ["", "로그인이 필요하다고 나오면:", ...central] : h?.failHint?.length ? ["", ...h.failHint] : []),
    ];
  // 세션이 살아 있다는 사실 자체가 안내의 절반이다 — 종전엔 창이 사라져 사용자가 '내가 뭘 잘못했나'로 끝났다.
  return [line, ...body, line].join("\n");
}

// 명령 자체를 못 찾은 경우(exit 127) — "다시 시작하세요(<bin>)"는 **같은 실패를 한 번 더 시키는 안내**다.
//  원인은 십중팔구 이 세션의 PATH(#1541 실측): 노드를 데스크톱 앱(GUI)에서 재시작하면 등록 절차가 GUI 의 최소
//  PATH 를 구웠고, pane 은 그걸 물려받아 하네스를 못 찾는다. 처방은 "터미널에서 노드 재시작" 한 줄이다
//  (kit cmd-node 가 로그인 셸 PATH 를 굽도록 고쳐진 뒤로는 그 한 번으로 영구 해결된다).
export function harnessNotFoundNotice(harnessKey: string): string {
  const line = "─".repeat(60);
  const h = HARNESSES.find((x) => x.key === harnessKey);
  const label = h?.label || harnessKey;
  const bin = h?.bin || harnessKey;
  return [
    line,
    `${label} — 실행 파일(${bin})을 이 세션의 PATH 에서 찾지 못했습니다.`,
    "",
    `이 PC 에 ${bin} 이 설치돼 있는데도 이 메시지가 나오면, 노드가 좁은 PATH 로 시작된 것입니다`,
    "(데스크톱 앱에서 노드를 시작하면 생길 수 있습니다). 이 PC 의 터미널에서 아래 한 줄을 실행하세요:",
    "",
    "    lively node stop && lively node --daemon",
    "",
    `설치돼 있지 않다면 먼저 설치하세요. 그 뒤 이 세션에서  ${bin}  을 입력하면 이어서 쓸 수 있습니다.`,
    line,
  ].join("\n");
}

/**
 * pane 실행 argv를 mux 옵션 뒤에 싣는다(순수).
 *
 * Windows psmux 3.3.7은 `new-session ... <argv>`처럼 구분자 없이 받은 위치 인자를 한 문자열로 합쳐
 * 기본 PowerShell의 `-Command`로 다시 실행한다. 그래서 공백·따옴표가 재해석되고, 긴 EncodedCommand는
 * 바깥 PowerShell까지 한 번 더 생겨 CreateProcessW가 실패했다(#3982 hammurabi 실측).
 *
 * psmux의 tmux 호환 계약은 `--` 뒤 인자를 raw argv로 서버에 전달해 직접 실행하는 것이다. 이 경계를 쓰면
 * 값은 셸 문법이 아니라 위치 인자 그대로 남는다. POSIX tmux 경로는 검증된 종전 argv를 유지한다.
 */
export function paneLaunchArgv(argv: readonly string[], platform: string = process.platform): string[] {
  return platform === "win32" && argv.length ? ["--", ...argv] : [...argv];
}

// 하네스 실행 argv → 런처로 감싼 argv. cmd 가 비면 감쌀 하네스가 없으므로 플랫폼 셸을 띄운다.
//
// ⚠ Windows(psmux 노드)에서는 감싸지 않는다 (#1541 실측). 이 런처는 **POSIX 셸 스크립트**인데
//  Windows 노드의 pane 셸은 PowerShell 이라 그 스크립트가 그대로 파싱된다 → 하네스는 시작조차 못 하고
//  세션이 즉사한다. 사용자가 본 화면 그대로:
//    위치 줄:5 문자:2  + [ "$rc" -eq 0 ] && exit 0
//    '[' 뒤에 형식 이름이 없습니다. / '&&' 토큰은 이 버전에서 올바른 문 구분 기호가 아닙니다.
//  감싸지 않으면 하네스가 **직접** 뜬다(정상 동작 회복). 대신 #1516 의 사후회복(하네스가 비정상 종료해도
//  세션은 셸로 남는다)이 Windows 에선 없다 — 그건 알려진 갭이고, PowerShell 판 런처는 별도로 만들어야 한다.
//  ⚠ 여기서 문자열 보간으로 PowerShell 스크립트를 조립하지 말 것: 이 자리는 하네스·플래그가 위치인자로만
//   들어가야 하는 인젝션 경계다(위 LAUNCH_SH 주석). 검증 없이 급조한 래퍼를 끼우는 것보다 안 감싸는 게 낫다.
//   하네스 세션은 ConPTY 에 UTF-8 을 직접 쓰고 xterm.js 가 UTF-8 로 디코드한다. 빈 Windows pane은
//   실행 정책에 막힌 PowerShell을 피하려고 cmd.exe를 raw argv로 직접 실행한다(#3982).
// ── 판이 아는 인자만 붙이기 (#5332 — Harness.tuiProbeArgv) ──
//  런처 스크립트의 `shift` 바로 뒤(그때 "$1" 이 실행 파일이다)에 끼우는 줄들. 값은 카탈로그 리터럴이고 아래 모양만 통과시켜
//  스크립트에 그대로 적는다(따옴표·공백·셸 문자가 들어올 수 없다). 붙이는 자리는 argv **끝** — 이어 열기 인자 수(nres)로
//  자르는 LAUNCH_STOP_SH ② 갈래도 그 뒤의 인자는 그대로 두므로 새 대화로 다시 띄울 때도 따라간다.
//  `--help` 를 못 읽으면(실행 파일 없음 등) grep 이 실패해 안 붙인다 — 이어지는 "$@" 가 종전대로 127 안내를 낸다.
const PROBE_FLAG_RE = /^--[a-z][a-z0-9-]{0,40}$/;
export function launchProbeLines(flags: readonly string[]): string[] {
  return flags.filter((f) => PROBE_FLAG_RE.test(f))
    .map((f) => `if "$1" --help 2>/dev/null | grep -qF -- '${f}'; then set -- "$@" '${f}'; fi`);
}
function withProbe(script: string, flags: readonly string[]): string {
  const lines = launchProbeLines(flags);
  if (!lines.length) return script;
  const rows = script.split("\n");
  const at = rows.findIndex((r) => /shift [0-9]/.test(r));
  if (at < 0) return script;
  return [...rows.slice(0, at + 1), ...lines, ...rows.slice(at + 1)].join("\n");
}

/**
 * @param opts.stopRule  하네스 종료 규칙을 따르는 세션인가(#4695 — 매니지드 ∧ STOP_RULE_HARNESSES). 참이면 런처 ①②③(LAUNCH_STOP_SH).
 * @param opts.resumeArgc 실행 파일 바로 뒤에 붙은 이어 열기 인자 수(②가 빼는 수). 0 이면 ② 는 없다.
 * @param opts.lent      중앙의 로그인을 빌려 쓰는 자리인가(내 컴퓨터의 격리 실행) — 실패 안내가 달라진다.
 * @param opts.resume    이어 여는 대화의 번호 — 실패 안내가 그 대화를 다시 여는 명령을 준다.
 */
export function harnessLaunchArgv(harnessKey: string, cmd: string[], platform: string = process.platform, opts: { stopRule?: boolean; resumeArgc?: number; lent?: boolean; resume?: string } = {}): string[] {
  const managed = harnessKey === "codex" && cmd?.[0] === "codex" ? nodeCodexBin() : "codex";
  const argv = managed !== "codex" ? [managed, ...cmd.slice(1)] : Array.isArray(cmd) ? cmd : [];
  // Windows도 검증한 실행 파일은 이 옵션을 지원한다. 기존 설치의 raw argv는 그대로 둔다.
  if (platform === "win32" && managed !== "codex") return [...argv, "--no-daemon"];
  // #3982 hammurabi 실측: Windows PowerShell 5.1은 CreateProcessW access denied였고, 명령 없는 pane도
  // psmux가 실행 가능성이 아니라 파일 존재만 보고 그 PowerShell을 먼저 골라 즉시 죽었다. 빈 pane은 실행 정책의
  // 영향을 받지 않는 cmd.exe를 명시한다. 실제 하네스 argv는 계속 raw argv 직접 실행 경계를 탄다.
  if (platform === "win32") return argv.length ? argv : ["cmd.exe", "/K"];
  if (!argv.length) return argv;
  //  #5332 — 그 하네스 자신을 TUI 로 띄울 때만 판 확인 줄을 끼운다(argv[0] 이 그 실행 파일). 시험·대역 명령(`sh -c …`)엔 안 붙는다.
  const h = HARNESSES.find((x) => x.key === harnessKey);
  const probe = h?.tuiProbeArgv?.length && cmd?.[0] === (h.bin || h.key) ? h.tuiProbeArgv : [];
  if (opts.stopRule && STOP_RULE_HARNESSES.has(harnessKey)) {
    const nres = Number.isInteger(opts.resumeArgc) && (opts.resumeArgc as number) > 0 ? String(opts.resumeArgc) : "0";
    return ["sh", "-c", withProbe(LAUNCH_STOP_SH, probe), "lively-launch", harnessFailNotice(harnessKey, { lent: opts.lent, resume: opts.resume }), harnessNotFoundNotice(harnessKey), nres, ...argv];
  }
  //  #6053 — 이어 열기로 띄운 판이면 «대화를 못 찾음» 과 «로그인 만료» 를 구분하는 안내를 준다(harnessFailNotice 머리말).
  const resumed = Number.isInteger(opts.resumeArgc) && (opts.resumeArgc as number) > 0;
  return ["sh", "-c", withProbe(LAUNCH_SH, probe), "lively-launch", harnessFailNotice(harnessKey, { resumed, lent: opts.lent, resume: opts.resume }), harnessNotFoundNotice(harnessKey), ...argv];
}

/** #6704 — 멈출 수 있는 판의 표식(판의 첫 프로세스 인자). */
export const SEAT_ARGV0 = "lively-seat";
/**
 * #6704 — 사람의 컴퓨터에서 도는 판을 **통째로 멈췄다 이을 수 있게** 감싼다. 연결이 끊긴 컴퓨터의 세션을 중앙이 이어받으려면, 그 컴퓨터의
 *  하네스가 제때 멈춰야 한다(node/lease-guard.ts).
 *  ⚠ 런처를 그대로 두고 멈추면 안 된다(2026-12-22 실측 — 맥 · 우분투): tmux 는 판의 첫 프로세스가 멈추면 곧바로 SIGCONT 를 보내고
 *   (server_child_stopped), 깨어난 런처(set -m)는 자식의 멈춤을 «작업이 멈췄다» 로 읽어 터미널을 도로 가져가고 안내 + 셸로 떨어진다. 다시
 *   이어도 하네스는 뒤로 밀려나 입력을 못 받는다. 그래서 아무것도 하지 않는 껍데기를 맨 위에 두고 **그 아래만** 멈춘다.
 *  껍데기는 작업 제어를 켜지 않으므로 #1535 의 전면 프로세스 판정은 그대로다(전면 그룹의 대표는 여전히 하네스다 — 실측).
 */
export function seatArgv(argv: string[], platform: string = process.platform): string[] {
  return platform === "win32" || !argv.length ? argv : ["sh", "-c", '"$@"; exit $?', SEAT_ARGV0, ...argv];
}

// 로그인 전용 세션(#1516) — 관리탭 [연결된 AI 계정]의 [로그인]이 여는 세션.
//  종전엔 `harness: codex` 세션을 열었는데, **자격이 만료된 바로 그 상태에서는 그 세션도 즉사**해서
//  로그인하려고 연 세션이 로그인 화면을 못 보여주는 데드락이었다. 로그인은 하네스 TUI 가 아니라
//  **셸에서 로그인 명령을 직접** 돌려야 한다.
//  codex: logout(만료 자격 제거) → device-auth 로그인 → 끝나면 셸로 남아 바로 `codex` 를 칠 수 있다.
//  claude: 종전엔 로그인이 TUI 안 슬래시 커맨드(/login)뿐이라 자동화할 수 없었다 → null(종전대로 claude 세션을 연다).
//   ⚠ 이 전제는 낡았다(재실측 2026-08-26, claude 2.1.246): `claude auth login`(logout·status 도) 이 **셸 서브커맨드로**
//    생겼다. 즉 #1516 이 codex 에만 준 '로그인 전용 세션'을 claude 에도 줄 수 있고, 그러면 '자격이 만료돼 세션이
//    즉사해 로그인 화면조차 못 보는' 데드락이 claude 에서도 풀린다. 온보딩 안내는 이미 그 한 줄로 바꿨고
//    (loginSteps·failHint), 이 자리(관리탭 [연결된 AI 계정]의 [로그인])는 #1516 표면이라 별도로 손댄다.
//  grok: #2477 로 **인라인 카드**가 열렸지만(주소·코드를 화면이 보여 준다) 이 자리도 함께 열어 둔다 —
//   인라인이 시작조차 못 했을 때 화면이 내려보내는 폴백 창이 바로 이것이고, 여기가 null 이면 그 사람은
//   **아무 안내도 없는 맨 셸**에 떨어진다. `grok login --device-auth` 는 codex 와 같은 모양이고
//   `grok logout`(Sign out and clear cached credentials)도 있어 같은 흐름이 그대로 성립한다(실측 2026-09-01, 1.0.13).
//  ⚠ 나머지 하네스는 **지금도 null 이 정답**이다(#1695 실측 + 2026-09-01 재실측). '무인으로 한 줄' 이어야 하는데:
//   · antigravity(agy): 로그인 서브커맨드가 여전히 없다(agy 1.1.22 --help 재확인 — install·update·plugin·mcp·
//     mic-serve·models·agent·changelog뿐). 인증은 하네스를 켜면 하네스가 띄운다(원격이면 주소+코드).
//     `agy -p` 가 인증을 띄우긴 하지만 **파이프 stdin 을 거절**하고(주소도 없이 즉시 실패) 대기가 60초
//     하드 타임아웃이라 무인 한 줄로 못 쓴다 — 그래서 agy 는 **인라인 터미널**로 간다(#2477).
//   · opencode: `opencode auth login` 이 있으나 **제공자를 고르는 대화형 TUI** 라 codex 의 device-auth 처럼
//     비대화형 한 줄이 아니다(실측). 셸에서 그대로 치는 게 나아 failHint 로 안내한다.
//
//  ⚠ 바이너리는 `"$3"` 로 **인자로** 넘긴다 — 스크립트 본문에 이어붙이면 하네스가 늘 때마다 사본이 는다.
//   값은 아래 표의 리터럴에서만 오므로 사용자 입력이 셸에 닿지 않는다.
const LOGIN_SH = [
  'printf \'\\n%s\\n\\n\' "$1"',
  '"$3" logout >/dev/null 2>&1 || true',
  '"$3" login --device-auth || true',
  'printf \'\\n%s\\n\' "$2"',
  'exec "${SHELL:-/bin/sh}" -il',
].join("\n");
/** 로그인 전용 세션을 만들 수 있는 하네스 → (실행파일, 사람에게 보일 이름, 확인 명령). 표에 없으면 null. */
const LOGIN_CLI: Record<string, { bin: string; label: string; status: string }> = {
  codex: { bin: "codex", label: "Codex", status: "codex login status" },
  grok: { bin: "grok", label: "Grok", status: "grok models" },
};
export function harnessLoginArgv(harnessKey: string): string[] | null {
  if (harnessKey === "cursor") {
    const script = [
      "printf '\\nCursor 로그인을 시작합니다. 표시되는 주소를 브라우저에서 열어 주세요.\\n\\n'",
      `NO_OPEN_BROWSER=1 ${CURSOR_BIN} login || true`,
      `printf '\\n다시 확인하려면  ${CURSOR_BIN} status  를 입력하세요.\\n'`,
      "exec \"${SHELL:-/bin/sh}\" -il",
    ].join("\n");
    return ["sh", "-c", script];
  }
  const c = LOGIN_CLI[harnessKey];
  if (!c) return null;
  const line = "─".repeat(60);
  const intro = [line, `${c.label} 로그인을 시작합니다.`,
    "잠시 뒤 나오는 주소를 브라우저에서 열고, 함께 표시되는 일회용 코드를 입력하세요.", line].join("\n");
  const done = [line, `로그인 절차가 끝났습니다. 확인하려면  ${c.status}  를 입력해 보세요.`,
    `이 세션에서 바로 쓰려면  ${c.bin}  을 입력하세요.`, line].join("\n");
  return ["sh", "-c", LOGIN_SH, "lively-login", intro, done, c.bin];
}

// 실행 모드(#1007+) → 격리 pane 에 실을 `-e` env 인자. 순수 함수라 단위테스트로 계약을 못박는다(terminal-sessions.test.ts).
//  incognito 는 readonly 보다 강함(lively 전체 차단 + LIVELY_OFF 로 훅까지 off). 둘 다면 incognito.
//  ⚠ **전이기 dual-env**: 새 LIVELY_MODE(주 신호) + 구 LIVELY_READONLY/LIVELY_INCOGNITO 를 함께 실어, x-lively-mode 헤더가 아직
//   전파 안 된 설치(구 boolean 헤더만, self-update 1세션 지연)에서도 격리가 fail-open 되지 않게. 전파 완료 후 #1021 에서 구 env 제거.
export function modeEnvArgs(input: { readOnly?: boolean; incognito?: boolean }): string[] {
  return Object.entries(sessionPrivacyEnv(input)).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
}

export function sessionPrivacyEnv(input: { readOnly?: boolean; incognito?: boolean }): Record<string, string> {
  if (input.incognito) return { LIVELY_MODE: "incognito", LIVELY_INCOGNITO: "1", LIVELY_OFF: "1" };
  if (input.readOnly) return { LIVELY_MODE: "readonly", LIVELY_READONLY: "1" };
  return {};
}

// 화면 테마(#1683) — 값 정규화와 `-e` env 조립. modeEnvArgs 와 같은 자리·같은 모양(순수 함수 → 계약을 테스트로 못박는다).
//
// 왜 pane 에 내려보내나: 터미널 안에서 도는 하네스·TUI 가 **배경에 맞는 색**을 골라야 읽힌다. 밝은 배경에
//  밝은 회색으로 쓰면 안 보이고, 그 반대도 마찬가지다. 터미널이 앱에게 배경을 알려주는 표준 통로는 둘이다 —
//   · OSC 11 질의 응답 — 앱이 물어보면 터미널이 답한다. 웹터미널은 xterm 이 자동으로 답한다
//     (실증: 배경 #111726 → `ESC]11;rgb:1111/1717/2626`). **물어보는** 도구는 이 env 없이도 맞게 고른다.
//   · COLORFGBG env — 물어보지 않고 env 를 읽는 도구(vim/neovim 의 background 자동판정, less 등)를 위한 보강.
//  LIVELY_THEME 은 우리 훅·스킬이 읽을 명시 값이다(COLORFGBG 는 값 규약이 느슨해 해석이 갈린다).
//
// ⚠ 하네스의 설정 파일(~/.claude/settings.json 의 theme 등)은 **고치지 않는다** — 사람의 설정이고 킷이
//  보존하기로 한 키다(kit/adapters/*/uninstall.mjs). 터미널이 하는 표준 신호까지가 우리 몫이다.
// ⚠ pane env 는 exec 시점 고정 → **새 세션부터** 적용된다(LANG #633·TZ #778·SESSION_ID #852 와 같은 성질).
export function normalizeTheme(v: unknown): "dark" | "light" | undefined {
  const s = String(v ?? "").trim().toLowerCase();
  return s === "dark" || s === "light" ? s : undefined;
}
export function themeEnvArgs(theme: unknown): string[] {
  const t = normalizeTheme(theme);
  if (!t) return [];   // 모르면 아무것도 안 넣는다 — 종전 동작(무회귀). 억지 기본값이 더 나쁘다.
  // COLORFGBG "<fg>;<bg>" ANSI 번호 — 다크는 밝은 글자(15) on 검정(0), 라이트는 그 반대.
  return ["-e", `COLORFGBG=${t === "dark" ? "15;0" : "0;15"}`, "-e", `LIVELY_THEME=${t}`];
}

// ── 하네스별 테마 주입 (#1683 후속) ─────────────────────────────────────────
//
// 왜 따로 필요한가: 위 COLORFGBG·OSC 11 은 "터미널이 배경을 알려주는" 표준 통로인데, **AI 하네스 대부분은
//  그걸 묻지 않고 자기 설정에 저장한 테마를 쓴다**(실측: Claude Code 는 settings.json 의 theme 을 읽고
//  터미널에 묻지 않는다 — 그래서 앱을 다크로 바꿔도 하네스 화면은 라이트 그대로였다).
//
// 원칙 — **사람의 설정 파일을 고치지 않는다.** 하네스 설정의 theme 은 그 사람이 고른 값이고 킷이 보존하기로
//  한 키다(kit/adapters/*/uninstall.mjs). 대신 **실행 시점에만 얹는 방법**(플래그·env)이 있는 하네스에만
//  세션 스코프로 준다. 그 방법이 없는 하네스는 **손대지 않는다** — 전역 설정을 대신 고치면 라이블리 밖에서
//  쓰는 그 사람의 세션까지 바뀌고, 비격리 박스에서는 그 파일이 **구성원 공유**라 남의 화면까지 바꾼다.
//
// 하네스별 실측 (2026-08-20, 이 박스의 설치본 기준):
//  · claude      — `--settings '{"theme":"dark"}'`  ★검증: 다크·라이트로 각각 띄워 pane ANSI 색이 갈리는 것 확인
//  · codex       — `-c tui.theme=<이름>` + `FORCE_COLOR=1`
//                  (`-c key=value` 오버라이드. 테마는 dark/light 가 아니라 **이름**). `/theme` 은 구문 강조만
//                  바꾸고 입력칸 팔레트는 시작 때 감지한 터미널 배경에 묶인다. 터미널 화면을 실행 중 바꾸면
//                  본문은 라이트인데 입력칸만 다크로 남아 글자가 안 보이는 Codex 회귀가 있다. 기본색 렌더링은
//                  입력칸 배경을 터미널의 default/reset 색에 맡겨 xterm 의 현재 테마를 그대로 따른다.
//                  근거: openai/codex#45163(시작 팔레트 캐시·우회), #14105(실행 중 테마 전환 재현),
//                  #41242(Windows 라이트 테마 재현).
//  · opencode    — `OPENCODE_CONFIG_CONTENT` env     (설정을 통째로 문자열로 받는다)
//  · antigravity — 없음. 테마는 있으나(~/.gemini/antigravity-cli/settings.json 의 colorScheme) 실행 시점
//                  주입 경로가 없다(플래그·env 스캔 음성). 위 원칙대로 손대지 않는다.
//  · grok        — 테마 기능 자체가 없다(--help·inspect·바이너리 스캔 모두 음성).
//
// ⚠ 값은 여기 한 곳에서만 고친다. codex 의 이름은 그 하네스가 가진 테마 목록에서 고른 것이라
//  하네스가 목록을 바꾸면 여기만 손보면 된다.
const HARNESS_THEME: Record<string, { argv?: (t: "dark" | "light") => string[]; env?: (t: "dark" | "light") => string[] }> = {
  claude: { argv: (t) => ["--settings", JSON.stringify({ theme: t })] },
  codex: {
    argv: (t) => ["-c", `tui.theme=${t === "dark" ? "one-half-dark" : "one-half-light"}`],
    env: () => ["FORCE_COLOR=1"],
  },
  opencode: { env: (t) => [`OPENCODE_CONFIG_CONTENT=${JSON.stringify({ theme: t })}`] },
};

/** 이 하네스가 실행 시점 테마 주입을 지원하나 — 화면이 "이 하네스는 앱 테마를 따릅니다"를 말할 근거. */
export function harnessFollowsTheme(harnessKey: string): boolean {
  return !!HARNESS_THEME[String(harnessKey || "")];
}

/** 하네스 실행 argv 에 덧붙일 테마 인자. 지원 안 하면 빈 배열(무회귀). */
export function harnessThemeArgv(harnessKey: string, theme: unknown): string[] {
  const t = normalizeTheme(theme);
  const h = HARNESS_THEME[String(harnessKey || "")];
  return t && h?.argv ? h.argv(t) : [];
}

// 상시(managed) 세션 statusLine — 세션 사용량(5시간·7일 rate-limit 소진율) 수집구.
//  rate_limits 는 **statusLine stdin 에만** 실린다(hook stdin·REST 어디에도 없음 — Claude Code 문서 확인) → 이 경로가
//  게이트웨이가 그 값을 얻는 유일 길이다. usage-report.mjs 가 파싱해 POST /api/ui/terminal/usage 로 계정 단위 보고한다.
//  ⚠ 스폰타임 --settings 로만 얹는다(theme 과 동일 검증된 seam, catalog.ts HARNESS_THEME 주석). 사람 설정 파일 불변이고
//   **managed 세션에만** 준다 — 사람 웹터미널 세션의 footer 를 바꾸지 않기 위해(스폰타임 --settings 는 파일 statusLine 을 덮음).
//  ⚠ node 는 실행 셸 PATH 에 없을 수 있어(#355) 번들 node 우선·PATH node 폴백을 command 안에서 sh 로 해소한다.
//   $HOME 은 그 세션 셸이 확장(설치시점 아님) — 프로필/계정 무관하게 그 홈의 훅·번들노드를 가리킨다.
function managedStatusLineSpec(): { type: string; command: string } {
  const script = "$HOME/.lively/hooks/usage-report.mjs";
  const bundled = "$HOME/.lively/runtime/current/bin/node";
  return { type: "command", command: `N="${bundled}"; [ -x "$N" ] || N=node; exec "$N" "${script}"` };
}

// 마지막 답이 70분을 넘긴 긴 대화를 이어 열면 Claude Code는 «Resume from summary / Resume full session as-is» 창에서 기다린다. 미리 만들어 둔 요약
//  (<대화>/precompact.json)이 있을 때만 뜬다. 고를 때까지는 넣은 말도 들어가지 않는다. 이 값이면 묻지 않고 그대로 연다(실측 2026-12-28, claude 2.1.358).
//  공개 문서에 없는 변수다. 사라지면 창이 다시 뜬다.
const RESUME_AS_IS_ENV = { CLAUDE_CODE_RESUME_THRESHOLD_MINUTES: "100000000" };

/**
 * 하네스 스폰 argv 에 얹을 설정 인자.
 *  · claude — `--settings` 하나에 theme·statusLine·(막을 때) env 를 **한 객체로 합쳐 한 번만** 준다.
 *    같은 `--settings` 플래그를 두 번 줬을 때 머지되는지 뒤가 이기는지가 미검증이라 합쳐서 준다(안전).
 *  · codex — 테마 argv 뒤에 (막을 때) ChatGPT 앱 끄기 `-c features.apps=false`(#6302 — claude-ai-connectors-off.ts 머리말).
 *  · 그 밖 — statusLine 주입 경로도 끌 커넥터 값도 없어 종전 테마 argv 그대로(무회귀).
 *  blockMemberAiConnectors — 구성원 AI 계정 커넥터를 막은 워크스페이스인가(판정: claude-ai-connectors-policy.memberAiConnectorsBlocked).
 */
export function harnessSettingsArgv(harnessKey: string, opts: { theme?: unknown; managed?: boolean; platform?: string; blockMemberAiConnectors?: boolean; accepted?: boolean; asIs?: boolean }): string[] {
  const key = String(harnessKey || "");
  if (key !== "claude") {
    const theme = harnessThemeArgv(key, opts.theme);
    return key === "codex" && opts.blockMemberAiConnectors ? [...theme, ...CODEX_APPS_OFF_ARGV] : theme;
  }
  const s: Record<string, unknown> = {};
  const t = normalizeTheme(opts.theme);
  if (t) s.theme = t;
  // statusLine 명령은 POSIX 셸 문법이라 Windows Claude에는 싣지 않는다. theme JSON은 paneLaunchArgv의
  // psmux 직접 실행 경계가 보존하므로 Windows에서도 안전하다(#3982).
  if (opts.managed && opts.platform !== "win32") s.statusLine = managedStatusLineSpec();
  //  #4427 — 구성원 AI 계정 커넥터를 막은 워크스페이스: claude.ai 커넥터를 싣지 않는다(claude-ai-connectors-off.ts 머리말 — 실측·경계).
  if (opts.blockMemberAiConnectors || opts.asIs) s.env = { ...(opts.blockMemberAiConnectors ? CLAUDE_AI_CONNECTORS_OFF_ENV : {}), ...(opts.asIs ? RESUME_AS_IS_ENV : {}) };
  //  #6704 — 옮겨 온 대화다. 앞 컴퓨터에서 이미 자동 승인으로 돌고 있었으므로 이 홈에서 처음이라고 «Bypass Permissions mode» 확인을 다시 받지 않는다.
  //   받는 동안 이어받은 일이 멈춘다. 이 실행에만 듣고 사람의 설정 파일은 바뀌지 않는다(실측 2026-12-23, claude 2.1.357).
  if (opts.accepted) s.skipDangerousModePermissionPrompt = true;
  return Object.keys(s).length ? ["--settings", JSON.stringify(s)] : [];
}

// ── 실행 중 세션의 테마 전환 (#1683 후속2) ─────────────────────────────────
//
// 왜 별도인가: 위 harnessThemeArgv/EnvArgs 는 **새로 뜨는** 세션에만 통한다. pane env·실행 인자는 exec 시점에
//  고정되고, 하네스는 시작할 때 테마를 정한 뒤 설정을 다시 읽지 않는다(실측). 그런데 이미 열어 둔 탭도 같이
//  바뀌길 원하는 게 자연스럽다 — 그건 **하네스의 자체 명령**을 그 pane 에 넣어야만 된다.
//
// ⚠ 이건 '계약'이 아니라 '화면 조작'이다. 아래 시퀀스는 그 하네스 TUI 의 메뉴 순서·라벨에 기댄다 —
//  하네스가 업데이트로 메뉴를 한 줄 추가하면 **그 하네스만 조용히 엉뚱한 테마로 바뀐다**. 그래서
//   ① 실측으로 확인한 하네스만 넣는다(verified 표시). 미확인 하네스는 넣지 않는다 — 틀린 테마로 바꾸는 것이
//      안 바꾸는 것보다 나쁘다.
//   ② 결과를 호출부가 사람에게 그대로 알린다(조용한 실패 금지).
//   ③ 값은 여기 한 곳 — 하네스가 UI 를 바꾸면 이 표만 고친다.
//
// 하네스별 실측 (2026-08-24, 이 박스 설치본):
//  · claude      — `/theme` ⏎ 로 번호 선택창(1 Auto · 2 Dark · 3 Light · …), 번호를 누르면 **그 자리에서 적용**.
//                  ★검증: 라이트 세션에 넣어 pane ANSI 색이 다크로 바뀌는 것 확인(38;5;137 사라지고 38;5;220·244 나타남).
//  · grok        — `/theme` 이 **순환**이다(Grok Day → Tokyo Night → Rose Pine Moon → oscura …). 원하는 테마를
//                  지정할 수단이 없어 **지원하지 않는다**(설정 모달은 다단계라 ① 원칙에 걸린다).
//  · codex       — `/theme` 은 **구문 강조** 테마다(전체 크롬 아님). 미검증이라 넣지 않는다.
//  · opencode    — `/themes` 선택창. 미검증이라 넣지 않는다.
//  · antigravity — 전용 명령 없음(`/config` → 검색 → 값 선택 다단계). 미검증이라 넣지 않는다.
export type LiveThemeStep =
  | { kind: "text"; text: string }   // 입력창에 글자를 넣는다(제출은 enter 단계가 한다)
  | { kind: "enter" }                // 제출
  | { kind: "wait"; ms: number };    // TUI 가 그릴 시간을 준다

const HARNESS_LIVE_THEME: Record<string, (t: "dark" | "light") => LiveThemeStep[]> = {
  // `/theme` ⏎ → 선택창 → 번호. 번호를 누르는 순간 적용되고 별도 ⏎ 가 필요 없다(실측).
  claude: (t) => [
    { kind: "text", text: "/theme" },
    { kind: "enter" },
    { kind: "wait", ms: 1200 },
    { kind: "text", text: t === "dark" ? "2" : "3" },
  ],
};

/** 이 하네스가 **실행 중** 전환을 지원하나(실측 확인된 것만 true). */
export function harnessLiveThemeSupported(harnessKey: string): boolean {
  return !!HARNESS_LIVE_THEME[String(harnessKey || "")];
}

/** 실행 중 전환 시퀀스. 지원 안 하면 빈 배열 — 호출부가 '지원하지 않음'으로 사람에게 알린다. */
export function harnessLiveThemeSteps(harnessKey: string, theme: unknown): LiveThemeStep[] {
  const t = normalizeTheme(theme);
  const f = HARNESS_LIVE_THEME[String(harnessKey || "")];
  return t && f ? f(t) : [];
}

/** 하네스 테마를 env 로 주는 경우의 tmux `-e` 인자. 지원 안 하면 빈 배열. */
export function harnessThemeEnvArgs(harnessKey: string, theme: unknown, platform?: string): string[] {
  //  #3626 — 윈도우 노드(psmux)는 옵션 값의 따옴표를 벗긴다(tmux-exec.ts encodeOptJson 실측). JSON 인 이 값은
  //   거기서 반드시 깨지므로 opencode 에는 얹지 않는다. codex 의 FORCE_COLOR=1 은 따옴표 없는 단순 값이라
  //   Windows에서도 안전하고, Windows 라이트 터미널에도 같은 입력칸 대비 회귀가 있어 보존한다.
  if (platform === "win32" && harnessKey !== "codex") return [];
  const t = normalizeTheme(theme);
  const h = HARNESS_THEME[String(harnessKey || "")];
  if (!t || !h?.env) return [];
  return h.env(t).flatMap((kv) => ["-e", kv]);
}

// ── 하네스 상태 DB 자리 (#5648) ────────────────────────────────────────────────────────────────
//  매니지드 세션 컨테이너(#2545)는 세션마다 따로 뜨지만 멤버 홈(/home/box_<slug>)은 **모든 세션 컨테이너가 9p 로 같이 붙는**
//   공유 저장소다. codex(0.157.1 실측)는 `~/.codex` 에 WAL 모드 SQLite(state_5·thread_history_1·logs_2·goals_1·memories_1·queue_1)를
//   두는데, WAL 은 공유 메모리(-shm mmap)가 프로세스 사이에서 맞아야 성립한다 — 샌드박스가 다른 codex 둘이 같은 파일을 쓰면 그
//   전제가 깨져 파일이 상한다(2026-11-21 실측: thread_history_1 ptrmap 손상, logs_2 «database disk image is malformed»).
//  증상: 세션이 종료 규칙(#4690)으로 꺼진 뒤 다시 들어가 지시를 보내면 `codex resume <id>` 가 «thread/resume failed … malformed» 로
//   죽고, 런처 ②(LAUNCH_STOP_SH)가 **새 대화**로 떨어진다(맥락·보낸 지시 유실). 새 대화마저 죽으면 ③ 안내 + 셸만 남는다.
//  처방: SQLite 자리(CODEX_SQLITE_HOME)만 컨테이너 안의 휘발 폴더로 옮긴다. 대화 원본(rollout jsonl)·자격·설정은 그대로 홈에 남고,
//   codex 는 빈 SQLite 에서 rollout 을 읽어 대화를 다시 세운다(같은 손상 홈에서 이 env 만 주고 resume → 이전 대화 복원 실측).
//   폴더가 없으면 codex 가 만든다(실측). 잃는 것: 그 DB 에만 있는 기억(memories)·목표(goals)의 세션 간 지속 — 대화 복원보다 작다.
//  ⚠ 세션 컨테이너 밖(셀프호스트·노드)은 로컬 파일시스템이라 SQLite 잠금이 선다 → 종전대로 홈에 둔다(무회귀).
//  ⚠ 다른 하네스는 이 자리를 안 쓰거나(claude = jsonl) 실측이 없다 — 얹지 않는다.
//  ⚠ 남은 자리: 훅 신뢰 1회 조회(codex-hook-trust-apply.ts — 몇 초 도는 app-server)는 CODEX_HOME 만 준다. 짧고 드물어 이번엔 두었다.
export const CODEX_SQLITE_HOME_IN_CONTAINER = "/tmp/lively-codex-sqlite";

/** 하네스 상태 DB 를 세션 컨테이너 안으로 옮기는 env (순수, 단일 출처). 해당 없으면 빈 객체.
 *  tmux pane 이 쓴다(아래 harnessStateEnvArgs · sessions.ts). */
export function harnessStateEnv(harnessKey: string, opts: { inSessionContainer: boolean }): Record<string, string> {
  if (harnessKey !== "codex" || !opts.inSessionContainer) return {};
  return { CODEX_SQLITE_HOME: CODEX_SQLITE_HOME_IN_CONTAINER };
}

/** 위 env 를 tmux `-e` 인자로 (순수). 해당 없으면 빈 배열. */
export function harnessStateEnvArgs(harnessKey: string, opts: { inSessionContainer: boolean }): string[] {
  return Object.entries(harnessStateEnv(harnessKey, opts)).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
}
