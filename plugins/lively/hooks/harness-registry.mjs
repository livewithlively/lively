// 하네스 어댑터 레지스트리 — "claude냐 codex냐" 이분법으로 24곳에 흩어져 있던 분기를 **하네스별 데이터** 한 벌로 모은다.
//
// 왜 데이터인가: 세 번째 하네스를 그대로 끼우면 24곳에 케이스를 하나씩 더하는 일이 되고, 그건 #1475 에서 실제로
//  터진 "한 군데 빠져 조용히 안 감"과 같은 구조다(#1221 이 죽은 어댑터에만 들어가 실배포에 안 나간 것도 같은 뿌리).
//  여기 표에 한 줄을 더하는 것으로 끝나야 '빠뜨릴 자리'가 사라진다.
//
// ⚠ 배치 제약 — 이 파일은 **훅과 같은 디렉터리에 있어야 한다.** 훅 스크립트들은 설치 시 `~/.lively/hooks/` 로
//  **평평하게** 복사되므로(user-install.installShared 의 HOOK_SCRIPTS), 훅이 import 하는 모듈이 다른 디렉터리에
//  있으면 설치된 자리에서 ERR_MODULE_NOT_FOUND 로 **훅이 통째로 죽는다**. 그래서 kit/hooks/ 에 두고
//  HOOK_SCRIPTS 에 등재한다(등재 누락은 kit/hooks/harness-registry.test.mjs 가 잡는다).
//  설치기(setup/user-install.mjs)는 발행물의 `.claude/hooks/harness-registry.mjs` 를 dynamic import 로 읽는다
//  — kit 소스 트리와 발행물의 상대 배치가 달라 정적 import 로는 양쪽을 동시에 만족시킬 수 없기 때문이다.
//
// ⚠ 런타임 의존 0 — 훅의 계약이다. node 내장만 쓴다(여기선 path/os 조차 안 쓰고 호출부가 HOME 을 넘긴다).

// ── 하네스 식별 ────────────────────────────────────────────────────────────
// 지원 목록. 새 하네스는 여기 + 아래 표에만 추가하면 된다.
export const HARNESS_IDS = ["claude", "codex", "opencode", "antigravity", "grok", "cursor"];

// 하네스 결정 — argv `--harness <n>` > env LIVELY_HARNESS > 기본 claude.
//  ⚠ 기본이 claude 인 건 종전 규약이다(미설정 = claude). 바꾸면 구설치가 조용히 다른 하네스로 취급된다.
//  ⚠ **모르는 값도 그대로 돌려준다**(정규화하지 않는다) — 종전 훅들의 동작이 그랬고, 이 값은 매니페스트 키와
//   게이트웨이 질의(`?harness=`)에 그대로 쓰이기 때문이다. 여기서 조용히 claude 로 바꾸면 오타 하나가
//   '남의 하네스 자산을 내 디스크에 깔았다'로 번진다. 표 조회(harness())만 claude 로 폴백한다(종전 placement 와 동일).
export function resolveHarness(argv = [], env = {}) {
  const i = Array.isArray(argv) ? argv.indexOf("--harness") : -1;
  return ((i > -1 ? argv[i + 1] : "") || env.LIVELY_HARNESS || "").toLowerCase().trim() || "claude";
}

// 이 값이 우리가 아는 하네스인가 — 진단·경고용(결정에는 쓰지 않는다).
export const isKnownHarness = (id) => HARNESS_IDS.includes(id);

// ── grok compat 이중발화 가드 (#1701) ─────────────────────────────────────────
// grok 은 ~/.claude/settings.json 의 훅을 **기본값으로 그대로 로드·실행**한다(compat — 실측). 즉 우리가 claude 에
//  등록한 러너들이 grok 세션에서도 돈다. 그 사본이 그대로 돌면 ① 같은 러너가 grok 네이티브 배선(grok-adapter)과
//  **두 번** 돌고 ② snake_case 파서가 grok 의 camelCase 페이로드를 오파싱해 "반쯤 되는" 상태가 된다(가장 나쁜 부류).
//  판정: GROK_HOOK_EVENT 는 grok 훅 러너가 **훅 프로세스에만** 항상 주입하는 예약 env 다(실측 — 세션의 툴
//  서브프로세스엔 없다. GROK_SESSION_ID 로 판정하면 grok 안에서 띄운 중첩 claude 세션까지 오탐한다). 그 env 가
//  있는데 우리 스스로 grok 경로로 부른 게 아니면(= grok-adapter 가 LIVELY_HARNESS=grok 으로 스폰) compat 경유
//  사본이므로 조용히 비켜선다. claude·codex·opencode 세션엔 GROK_HOOK_EVENT 가 없어 영향 0.
export function isForeignGrokInvocation(argv = process.argv.slice(2), env = process.env) {
  return !!env.GROK_HOOK_EVENT && resolveHarness(argv, env) !== "grok";
}

// ── cursor compat 이중발화 가드 (#4927) ───────────────────────────────────────
// Cursor 도 ~/.claude/settings.json 의 훅을 **기본으로** 돌린다(IDE 는 설정에서 끌 수 있지만 기본 켬, CLI 는 끄는 수단이
//  없다 — 번들 실측·Cursor 직원 확인). 그 사본은 Cursor 페이로드(camelCase 이벤트·Shell·`MCP:<툴>`)를 claude 형으로 읽어
//  «반쯤 되는» 상태가 되고(세션 상태 무음·`claude-<cursor id>` 로 오귀속·맥락 주입 유실), 우리 네이티브 배선(cursor-adapter)
//  이 있으면 **두 번** 돈다(우리가 stop·beforeSubmitPrompt 를 배선하면 CLI 는 claude 쪽 Stop·UserPromptSubmit 도 돌린다 — 실측).
//  판정(번들 실측): CURSOR_VERSION·CURSOR_PROJECT_DIR 는 Cursor 가 **훅 프로세스에만** 주는 env 다 — 에이전트의 셸 툴이
//   띄운 명령엔 CURSOR_AGENT=1 만 있고 이 둘은 없다(그래서 Cursor 안에서 셸로 띄운 claude 는 오탐하지 않는다).
//   ⚠ CLAUDECODE 가 있으면 비켜서지 않는다 — Claude Code 는 자기 훅·자식에 CLAUDECODE=1 을 준다. Cursor IDE 의 내장 터미널
//    env 가 미실측이라, 거기서 띄운 claude 세션의 우리 훅을 «Cursor 사본» 으로 오탐해 통째로 죽이는 쪽을 막는다(grok 가드의
//    «중첩 claude 세션 오탐 금지» 와 같은 경계).
//   사본의 모양: compat 사본은 claude 형 항목이라 **명령줄에 --harness 가 없다**(settings.json·플러그인 hooks.json 둘 다 — 실측).
//    명령줄에 하네스를 밝힌 러너(codex config.toml·grok·antigravity 어댑터가 띄운 것)는 Cursor 훅 env 를 물려받았어도 그 하네스의
//    것이라 비켜서지 않는다(격리 리뷰: 종전엔 Cursor 훅이 띄운 codex 의 러너까지 꺼졌다). 우리 어댑터가 인자 없이 띄우는 러너
//    (stop-writeback-gate)는 env LIVELY_HARNESS=cursor 로 온다. ⚠ env 만 보고 «선언됨» 으로 치지 않는다 — 부모에게서 물려받은
//    LIVELY_HARNESS=claude 가 있으면 사본이 그대로 통과한다.
//   ⚠ CURSOR_PROJECT_DIR 는 **있기만 하면** 된다 — IDE 는 폴더 없이 연 창에서 빈 값("")을 준다(2.6.13 번들 실측: 작업 폴더가
//    없으면 ""). 종전엔 빈 값을 «없음» 으로 읽어 그 창에서 compat 사본이 통째로 돌았다 — claude 형 기록 게이트의 block 이
//    Cursor 의 followup_message(자동 후속 메시지)로 바뀌어 붙고, 조직 훅이 이벤트마다 두 번 돌았다(#5647).
export function isForeignCursorInvocation(argv = process.argv.slice(2), env = process.env) {
  if (!env.CURSOR_VERSION || env.CURSOR_PROJECT_DIR === undefined || env.CLAUDECODE) return false;
  if (Array.isArray(argv) && argv.includes("--harness")) return false;
  return String(env.LIVELY_HARNESS || "").toLowerCase().trim() !== "cursor";
}

// Cursor CLI 승인 설정(cli-config.json)이 사는 디렉터리 — 번들 실측(cursor-config/paths.js): CURSOR_CONFIG_DIR >
//  $XDG_CONFIG_HOME/cursor > <HOME>/.cursor, **플랫폼 조건 없음**(문서는 Linux 만이라 했지만 코드는 macOS 에서도 XDG 를 본다).
//  ⚠ hooks.json·mcp.json·skills·agents·commands 는 이 계산을 **안 탄다**(homedir()/.cursor 고정) — 그래서 별도 축이다.
//  ⚠ LIVELY_HOME 격리면 env 를 따르지 않는다(opencode XDG·grok GROK_HOME 과 같은 계약 — 테스트가 실 홈을 오염시키지 않게).
export function cursorCliConfigDir(HOME, env = process.env) {
  if (env.LIVELY_HOME) return j(HOME, ".cursor");
  const ccd = String(env.CURSOR_CONFIG_DIR || "").trim();
  if (ccd) return ccd;
  const xdg = String(env.XDG_CONFIG_HOME || "").trim();
  return xdg ? j(xdg, "cursor") : j(HOME, ".cursor");
}

// path.join 을 안 쓰고 직접 잇는다(이 모듈은 내장 의존조차 두지 않는다는 계약). 구분자는 호출부 플랫폼을 따른다.
const SEP = process.platform === "win32" ? "\\" : "/";
const j = (...parts) => parts.filter(Boolean).join(SEP);

// claude 설정 디렉터리(settings.json 자리) — CLAUDE_CONFIG_DIR(프로필별 계정 격리 #346) > <HOME>/.claude.
//  ★ LIVELY_HOME(샌드박스 격리)이 켜져 있으면 CLAUDE_CONFIG_DIR 는 **그 샌드박스 안에 있을 때만** 존중한다.
//   밖이면(개발자 셸·웹터미널 세션이 상속한 **실 프로필**) 무시하고 <HOME>/.claude 로 간다.
//   실측(2026-08-19): 테스트가 LIVELY_HOME 만 주고 설치기를 돌렸는데 세션이 상속한 CLAUDE_CONFIG_DIR=<실 프로필>
//   이 그대로 이겨, 실 프로필 settings.json 에 **곧 지워질 임시 샌드박스** 훅 경로 20개가 써졌다 → 그 뒤 모든
//   세션의 SessionStart/UserPromptSubmit/… 훅이 `Cannot find module` 로 실패. opencode(XDG)·grok(GROK_HOME)은
//   LIVELY_HOME 이면 사용자 env 를 통째로 무시하지만 claude 는 프로필 격리 자체가 테스트 대상이라(self-update·
//   lively.test 가 샌드박스 안 CLAUDE_CONFIG_DIR 를 준다) '안이면 존중·밖이면 무시' 로 한다.
//  ⚠ 설치기(user-install)·self-update·sync-harness-assets·CLI(lively.mjs)의 CLAUDE_DIR 도 **같은 계산**이어야
//   한다(각자 인라인 — 발행물 배치가 달라 정적 import 를 못 하는 파일이 있다). 어긋나면 한쪽은 샌드박스에, 한쪽은
//   실 프로필에 쓴다. kit/hooks/harness-registry.test.mjs C6b~i·D4·D5 와 kit/setup/user-install.test.mjs ⑬ 이 잡는다.
//  포함 판정은 문자열 prefix 다(이 모듈은 path 를 안 쓴다) — 호출부는 절대경로를 넘긴다. 윈도우는 대소문자·구분자 무시.
const normDir = (p) => {
  let s = String(p || "").replace(/[\\/]+/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? s.toLowerCase() : s;
};
export const isInsideDir = (child, root) => {
  const c = normDir(child), r = normDir(root);
  return !!r && (c === r || c.startsWith(r + "/"));
};
export function claudeConfigDir(HOME, env = process.env) {
  const ccd = String(env.CLAUDE_CONFIG_DIR || "").trim();
  if (!ccd) return j(HOME, ".claude");
  if (env.LIVELY_HOME && !isInsideDir(ccd, env.LIVELY_HOME)) return j(HOME, ".claude");
  return ccd;
}

// codex 설정 디렉터리(config.toml · AGENTS.md · skills 자리) — CODEX_HOME > <HOME>/.codex. (#6053)
//  codex 는 CODEX_HOME 이 있으면 **그 폴더만** 읽는다(로그인 · 대화 · MCP · 훅 전부). 여럿이 쓰는 컴퓨터에서 라이블리는 세션에
//  구성원별 CODEX_HOME 을 준다(#6355 — src/node/member-ai.ts). 종전엔 설치기 · 자산 받기가 늘 <HOME>/.codex 에만 써서, 그 세션의
//  codex 는 라이블리 MCP · 훅 · 조직 스킬 없이 떴다(2026-12-21 실측 — «No MCP servers configured yet»). claude 의 CLAUDE_CONFIG_DIR 과
//  같은 구멍이고(#4135) 규칙도 같다: LIVELY_HOME(샌드박스)이 켜져 있으면 **그 안에 있을 때만** 존중한다.
//  ⚠ 설치기(user-install) · self-update · CLI(lively.mjs)도 **같은 계산**이어야 한다(각자 인라인 — claudeConfigDir 머리말과 같은 까닭).
export function codexHomeDir(HOME, env = process.env) {
  const ch = String(env.CODEX_HOME || "").trim();
  if (!ch) return j(HOME, ".codex");
  if (env.LIVELY_HOME && !isInsideDir(ch, env.LIVELY_HOME)) return j(HOME, ".codex");
  return ch;
}

// ── 표 ────────────────────────────────────────────────────────────────────
// claude 가 사람 없이 도는 진입점(CLAUDE_CODE_ENTRYPOINT) — 표의 claude.headless 가 쓴다(#4219).
const HEADLESS_ENTRYPOINTS = new Set(["sdk-cli", "sdk-ts", "sdk-py", "claude-code-github-action", "mcp"]);

// 각 하네스는 아래 축을 채운다. 축을 하나 늘리면 **모든 하네스가 그 축을 답해야** 한다 — 그게 '빠진 자리'를 없애는 방법이다.
//
//  home(HOME, env)      설정·자산이 사는 디렉터리
//  configFile(home)     그 하네스의 설정 파일(진단·배선 판정의 대상)
//  wiring               배선 방식: "settings-merge"(JSON 머지) | "sentinel-block"(파일 안 관리블록) | "plugin-file"(파일로 놓는 모듈)
//  assets[kind]         자산 배치 — {root(home), dir(디렉터리형인가), ext, compose(본문 변환기 이름)}
//  tools                이 하네스가 툴을 부르는 이름 — matcher 는 반드시 여기서 파생시킨다
//  mcp                  MCP 등록 스키마의 형태(설치기가 분기하는 지점)
//  autoApprove          자동승인 표면 — {kind, key(server,tool)}. kind 가 곧 reconcile 전략의 키다.
//  contextEnvelope      컨텍스트 주입 봉투: "raw" | "json" | "file"
//  reloadAssets         자산 변경이 같은 세션에 반영되나
//  events               우리 8이벤트 중 이 하네스가 지원하는 것(러너 배선 대상)
//  install              이 하네스를 **우리가 대신 깔 때** 필요한 사실(#2255) — 아래 설치 축 주석 참조
//  headless(payload, env, readHead)  사람이 대화하지 않는 실행인가(#4219) — 기록 fork 를 권하면 안 되는 자리.
//                        모르면 **참**(헤드리스)으로 답한다 — 틀린 «fork 로 넘겨라»는 기록 유실이고, 놓친 넛지는 시간뿐이다.
//
// ※ claude·codex 값은 **현재 동작을 그대로 옮긴 것**이다(테이블화는 동작 무변경). opencode 값은 #1519 실측
//   ([[opencode-harness-spec-1519]])에서 왔고, 아직 배선에 쓰이지 않는다(데이터만 먼저 둔다).

// ── 설치 축(install) 계약 (#2255) ─────────────────────────────────────────
// 하네스가 하나도 없는 사람에게 `lively install` 이 **대신 깔아 주기** 위한 사실. 전제는 **무인(비대화)** 이다 —
//  사람이 [y/N] 앞에서 멈추는 경로는 자동화가 아니라 반쪽이다(그게 이 프로젝트의 출발점이었다).
//  각 칸은 2026-08-28 에 **공급사 설치 스크립트 본문을 내려받아 읽고** 확정했다(문서가 아니라 스크립트가 근거 —
//  실제로 antigravity 문서가 광고하는 `--skip-path`·`--skip-aliases` 는 스크립트에 없었다).
//
//   docs                자동 설치가 불가능한 칸의 사람용 안내 URL(폴백은 안내지 침묵이 아니다)
//   posix / win         OS 별 한 벌. **null 이면 그 OS 엔 공급사 무인 설치 경로가 없다**(안내로 떨어진다)
//     .cmd              인터프리터에 넘길 한 줄
//     .shell            "sh" | "powershell" — cmd 를 어디에 넘기나
//     .env              무인화에 필요한 환경변수(프롬프트 억제). 없으면 생략
//     .binDir           설치 결과가 놓이는 자리 — **설치 직후 이 프로세스 PATH 에 얹어 재감지**하는 데 쓴다
//     .wiresPath        설치기가 스스로 영속 PATH(셸 rc · Windows User PATH)에 심는가.
//                        false 면 **우리가 심어야 한다** — 안 그러면 깔아 준 것이 그 창에서만 보인다(#2172 ④).
//     .integrity        설치기 자신의 무결성 검증 — "sha256"|"sha512"|null. 동의 화면이 이걸 정직하게 말한다.
//                        ⚠ null 은 결함이 아니라 **공급사의 선택**이고, 우리가 대신 검증할 방법이 없다는 뜻이다.
//     .requires         이 경로가 먼저 있어야 하는 다른 바이너리(예: npm). 없으면 생략
export const HARNESS = {
  claude: {
    id: "claude",
    label: "Claude Code",
    bin: "claude",
    // 설치(#2255) — 공식 네이티브 설치기. POSIX 는 rc 를 **안 건드린다**(claude 설치기가 사용자에게 떠넘긴다)
    //  → wiresPath:false 라 우리가 심는다(#2172 ④ `PATH: local-bin` 블록). Windows 는 `claude install` 이 User PATH 를 잡는다.
    install: {
      docs: "https://code.claude.com/docs/setup",
      posix: { cmd: "curl -fsSL https://claude.ai/install.sh | bash", shell: "sh", binDir: (HOME) => j(HOME, ".local", "bin"), wiresPath: false, integrity: "sha256" },
      win: { cmd: "irm https://claude.ai/install.ps1 | iex", shell: "powershell", binDir: (HOME) => j(HOME, ".local", "bin"), wiresPath: true, integrity: "sha256" },
    },
    // CLAUDE_CONFIG_DIR = 프로필별 계정 격리(#346). 없으면 <HOME>/.claude. LIVELY_HOME 샌드박스 밖의 값은 무시(claudeConfigDir 참조).
    home: (HOME, env = process.env) => claudeConfigDir(HOME, env),
    configFile: (home) => j(home, "settings.json"),
    configFormat: "json",
    wiring: "settings-merge",
    assets: {
      skill: { root: (h) => j(h, "skills"), dir: true, ext: "", compose: "markdown" },
      subagent: { root: (h) => j(h, "agents"), dir: false, ext: ".md", compose: "markdown" },
      command: { root: (h) => j(h, "commands"), dir: false, ext: ".md", compose: "markdown" },
    },
    tools: {
      // 파일 편집 — work-flag 의 '기록 인정' matcher 가 쓴다.
      edit: ["Edit", "Write", "MultiEdit", "NotebookEdit"],
      shell: ["Bash"],
      read: ["Read", "Grep", "Glob"],
      skill: ["Skill"],
      // 서브에이전트를 띄우는 툴 — 기록 fork 인정(#4217)의 matcher. Task 는 같은 툴의 옛 이름이다(2.1.278 -p 의 init
      //  툴 목록에 Task 가 있고 호출은 Agent 로 온다 — 실측).
      fork: ["Agent", "Task"],
      // MCP 툴 이름 조합 — matcher 를 문자열로 박지 말고 반드시 이걸로 만든다(하네스마다 형태가 다르다).
      mcp: (server, tool = "") => `mcp__${server}__${tool}`,
      mcpMatcher: (server) => `mcp__${server}__.*`,
    },
    // 서브에이전트 띄우기 툴콜 → {label, agentId, async} (#4217). 실측(2.1.278, PostToolUse): tool_input.description 이
    //  사람이 붙인 이름이고, 백그라운드로 뜨면 tool_response 가 곧바로 {isAsync:true, status:"async_launched", agentId} 다.
    //  동기 실행은 끝난 뒤에야 PostToolUse 가 오므로(그땐 자식의 기록이 이미 끝났다) async 가 아니다.
    //  응답에 두 필드가 다 없으면(모르는 형태) 입력으로 판단한다 — fork 는 항상 백그라운드다(Agent 툴 정의 원문).
    forkLaunch: (input, response) => {
      const r = response && typeof response === "object" ? response : {};
      const known = "isAsync" in r || "status" in r;
      const async = known ? (r.isAsync === true || r.status === "async_launched")
        : (input?.subagent_type === "fork" || input?.run_in_background === true);
      return { label: String(input?.description ?? ""), agentId: String(r.agentId ?? r.agent_id ?? ""), async };
    },
    // SubagentStop 페이로드의 자식 id(실측: agent_id — 위 agentId 와 같은 값).
    subagentId: (payload) => String(payload?.agent_id ?? ""),
    // fork 가 부모 대화를 툴 결과까지 통째로 물려받나(#6302) — `fork` 타입 정의 원문 «inherits your full conversation context»,
    //  #4201 §2-1 실측(fork 가 부모만 본 툴 결과로 기록). 헤드리스·기계 세션 여부는 별도 축(headless)이 가른다.
    forkCarriesContext: () => true,
    // 사람이 대화하지 않는 실행인가(#4219) — 여기엔 fork 타입이 없어(`Agent type 'fork' not found`, #4201 §11-2) 기록 fork 를
    //  권하면 안 된다. 훅이 물려받는 env 로 가른다(2.1.285 실측): 대화형 = ENTRYPOINT `cli` · SESSION_ATTENDED `1`,
    //  `claude -p` = `sdk-cli` · `0`. sdk-ts·sdk-py·github-action·mcp 는 바이너리의 entrypoint 분류표에서 같은 SDK·비대화 칸이다.
    headless: (_payload, env) => HEADLESS_ENTRYPOINTS.has(String(env?.CLAUDE_CODE_ENTRYPOINT ?? "")) || env?.CLAUDE_CODE_SESSION_ATTENDED === "0",
    mcp: { style: "claude-cli" },          // `claude mcp add --transport stdio …`
    autoApprove: { kind: "settings-allow", key: (server, tool) => `mcp__${server}__${tool}` },
    contextEnvelope: "raw",                // SessionStart raw stdout 이 곧 컨텍스트
    // 러너(run-custom)를 하네스가 끊는 상한(ms) — run-custom 의 맥락 이벤트 예산이 이보다 앞서 끝낸다(#5034).
    //  둘 다 runnerHooksBlock 이 timeout 을 안 주는 항목이라 하네스가 정한 값이다(미지정 기본값은 이벤트마다 다르다):
    //  UserPromptSubmit 30초는 실측(hook_cancelled timeoutMs 30000, #5034) · SessionStart 는 38초 넘게 «1분씩» 돌고도 안
    //  끊긴 실측(#4959 «running SessionStart hooks… 38s»)이 있어 하네스 기본 60초로 본다. 모르는 이벤트는 예산이 없다.
    runnerCapMs: { UserPromptSubmit: 30000, SessionStart: 60000 },
    reloadAssets: true,                    // reloadSkills:true 로 같은 세션 반영
    events: ["SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SubagentStop", "Notification", "PreCompact", "PostCompact"],
  },

  codex: {
    id: "codex",
    label: "Codex",
    bin: "codex",
    // 설치(#2255) — ⚠ **이 표에서 유일하게 프롬프트가 있는 설치기다**: 끝에서 `Start Codex now?` 를,
    //  brew/npm 판이 이미 있으면 `Uninstall the existing …?` 를 묻는다(/dev/tty 우선). CODEX_NON_INTERACTIVE=1
    //  이 그걸 끈다 — 이 env 없이 부르면 무인 설치가 아니다. 윈도우 자리는 %LOCALAPPDATA%\\Programs\\OpenAI\\Codex\\bin.
    install: {
      docs: "https://developers.openai.com/codex/cli/",
      posix: { cmd: "curl -fsSL https://chatgpt.com/codex/install.sh | sh", shell: "sh", env: { CODEX_NON_INTERACTIVE: "1" }, binDir: (HOME) => j(HOME, ".local", "bin"), wiresPath: true, integrity: "sha256" },
      win: { cmd: "irm https://chatgpt.com/codex/install.ps1 | iex", shell: "powershell", env: { CODEX_NON_INTERACTIVE: "1" }, binDir: (HOME, env = process.env) => j(env.LOCALAPPDATA || j(HOME, "AppData", "Local"), "Programs", "OpenAI", "Codex", "bin"), wiresPath: true, integrity: "sha256" },
    },
    // CODEX_HOME = 여럿이 쓰는 컴퓨터의 구성원별 자리(#6355). 없으면 <HOME>/.codex. LIVELY_HOME 샌드박스 밖의 값은 무시(codexHomeDir 참조).
    home: (HOME, env = process.env) => codexHomeDir(HOME, env),
    configFile: (home) => j(home, "config.toml"),
    configFormat: "toml",
    wiring: "sentinel-block",
    assets: {
      // 스킬은 Agent Skills 오픈표준 = claude 와 **같은 파일**.
      skill: { root: (h) => j(h, "skills"), dir: true, ext: "", compose: "markdown" },
      // 서브에이전트만 TOML(포맷이 다르다) · 커맨드는 스킬 폴더다(아래).
      subagent: { root: (h) => j(h, "agents"), dir: false, ext: ".toml", compose: "codex-toml" },
      // 커맨드 = **스킬 폴더**(skills/<id>/SKILL.md — `$<id>` 로 부른다). 커스텀 프롬프트(prompts/<id>.md = `/prompts:<id>`)는
      //  0.170 에서 빠졌다(«Unrecognized command» — 2026-11-18 실측, setup/user-install.mjs connectCommandFiles 머리말 ·
      //  0.172 바이너리엔 커스텀 프롬프트 문자열이 없다). 키트의 «여기 연결» 커맨드와 같은 꼴(스킬)로 깐다 — 스킬은 옛 판에도 있다.
      //  본문 변환은 codex-command-skill(sync-harness-assets — 코덱스 스킬이 읽는 name·description + 본문).
      //  스킬과 자리가 같다: id 는 종류를 가로질러 하나라(org_harness_asset.id PRIMARY KEY) 한 워크스페이스 안에선 안 겹치고,
      //   워크스페이스끼리 겹치면 먼저 받은 쪽이 그 자리를 갖는다(sync-harness-assets desiredBy — 생략은 stderr 한 줄).
      //  legacy — 종전 자리. 받은 목록에 그 자리로 적힌 사본은 sync 가 새 자리로 옮기며 거두고, 회수 화이트리스트에도 남긴다.
      command: { root: (h) => j(h, "skills"), dir: true, ext: "", compose: "codex-command-skill", legacy: [{ root: (h) => j(h, "prompts"), ext: ".md" }] },
    },
    tools: {
      edit: ["apply_patch"],               // codex 편집 툴 — 단 0.149.1+gpt-5.6 계열은 편집이 **셸로** 온다(아래 editShellRe)
      shell: ["Bash"],
      read: [],                            // 전용 툴 없음(셸로 한다)
      skill: [],                           // Skill 툴 없음 — 스킬은 프롬프트 인라인(#1475 §3 의 tracker 갭 원인)
      // 서브에이전트 띄우기(#4217) — v1 은 `spawn_agent` 로 정규화되고, v2 는 namespace 를 구분자 없이 이어
      //  `collaborationspawn_agent` 가 된다(codex-rs core/src/tools/mod.rs flat_tool_name). 어느 쪽인지는 기능 플래그가 아니라
      //  **모델**이 정한다(models_cache.json 의 multi_agent_version — 0.172.0 에선 gpt-6.x·gpt-5.6-sol/terra 가 v2, gpt-5.6-luna 가 v1).
      //  v2 이름은 0.172.0 훅 페이로드 실측(#6302 — tool_name "collaborationspawn_agent", 기다리기는 "collaborationwait_agent").
      fork: ["spawn_agent", "collaborationspawn_agent"],
      mcp: (server, tool = "") => `mcp__${server}__${tool}`,
      mcpMatcher: (server) => `mcp__${server}__.*`,
    },
    // 서브에이전트 띄우기 툴콜 → {label, agentId, async} (#4217, codex-rs @rust-v0.154.0 코드 근거):
    //  · spawn 은 자식에 입력만 넣고 곧바로 돌아온다(core/src/agent/control/spawn.rs:772-806) → 항상 async.
    //  · 이름표 자리 — v1 은 `message`(평문 과제)에 `기록:` 머리를 붙인다. ⚠ v2(`collaborationspawn_agent` — gpt-6.x·5.6 sol/terra
    //   등 지금 대부분의 모델, models_cache.json 의 multi_agent_version)는 `message` 가 **훅에도 암호문**(`gAAAAAB…`)으로 온다
    //   (0.172.0 실측 #6302 — 롤아웃만이 아니다). 평문은 `task_name`([a-z0-9_]) 뿐이라 그 머리 `record_` 로 알아본다
    //   (isRecordForkTaskName — 세션 주입 가이드의 codex 고정 호출이 이 이름을 쓴다).
    //  · tool_response 는 객체가 아니라 **JSON 문자열**이다 — v1 `{"agent_id","nickname"}` · v2 `{"task_name":"/root/<이름>"}`(agent_id 없음).
    forkLaunch: (input, response) => {
      let r = response;
      if (typeof r === "string") { try { r = JSON.parse(r); } catch { r = {}; } }
      r = r && typeof r === "object" ? r : {};
      const msg = String(input?.message ?? "");
      const task = String(input?.task_name ?? "");
      const agentId = String(r.agent_id ?? r.task_name ?? "");
      if (task) {
        const full = input.fork_turns == null || input.fork_turns === "all";
        const label = isRecordForkTaskName(task) ? `${RECORD_FORK_PREFIX} ${task}` : msg;
        return { label, agentId, async: full && !!agentId };
      }
      return { label: msg, agentId, async: true };
    },
    // SubagentStart/Stop 의 agent_id = 자식 스레드 id(hooks/src/schema.rs:606-622). 자식 턴이 정상 종료될 때 오고,
    //  중단(abort)엔 안 온다(core/src/session/turn.rs:615-617) — 그 경우 표시는 게이트의 TTL 이 걷는다.
    //  v2 는 띄울 때의 응답이 스레드 id 가 아니라 경로(`/root/<task_name>`)라, 자식 대화 파일(agent_transcript_path) 첫 줄
    //  session_meta 의 `agent_path` 를 같이 돌려준다(0.172.0 실측 — 첫 줄 앞 1KB 안). 둘 중 하나로 표시가 이어진다.
    subagentId: (payload, readHead = () => "") => {
      const ids = [String(payload?.agent_id ?? "")];
      const t = typeof payload?.agent_transcript_path === "string" ? payload.agent_transcript_path : "";
      if (t) {
        try { const m = /"agent_path"\s*:\s*"([^"]+)"/.exec(String(readHead(t) || "")); if (m) ids.push(m[1]); } catch { /* 못 읽으면 TTL 이 걷는다 */ }
      }
      return ids.filter(Boolean);
    },
    // fork 가 부모의 툴 결과까지 물려받나(#6302). multi_agent **v2 의 full fork**(`fork_turns:"all"`)는 부모가 모델에 보인 이력을
    //  통째로(툴 호출·결과·추론 포함) 물려주고 부모의 프롬프트 접두를 그대로 써서 캐시를 탄다 — `[multi_agent_v2] preserve_fork_prefix`
    //  (기본 true, **rust-v0.163.0 부터** — core/src/agent/history.rs prepare_forked_history · features/src/feature_configs.rs).
    //  0.172.0·gpt-6.1-sol 실측: 부모의 `cat` 결과에만 있던 값을 자식이 그대로 썼다 · 자식 첫 호출 캐시 적중 97.2%.
    //  그 전(0.154 실측 #4201 §13-2)과 v1(`fork_context`)은 사용자 말·최종 답만 물려줘 툴 결과가 없다(캐시 23.6%).
    //  0.177.4 의 session_meta.multi_agent_version 은 실제 스레드의 값이다. 이 값이 v1 이면 캐시가 v2 여도 v1 도구만 열린다.
    //  그 필드가 없던 0.172 에선 설치기가 켠 기능 또는 모델 캐시를 본다. 실제 fork_turns 도구도 보이는 세션에서만 사용한다.
    forkCarriesContext: (payload, env, io = {}) => {
      const t = typeof payload?.transcript_path === "string" ? payload.transcript_path : "";
      const line = t && io.readHead ? io.readHead(t, 128 * 1024).split("\n", 1)[0] : "";
      const row = JSON.parse(line);
      if (row?.type !== "session_meta") return false;
      const meta = row.payload;
      const m = /^(\d+)\.(\d+)\.(\d+)(?:$|[-+])/.exec(meta?.cli_version ?? "");
      if (!m || !versionAtLeast([+m[1], +m[2], +m[3]], CODEX_FULL_FORK_MIN)) return false;
      const home = String(env?.CODEX_HOME ?? "").trim() || (io.home ? j(io.home, ".codex") : "");
      if (!home || !io.readText) return false;
      let config = "";
      try { config = io.readText(j(home, "config.toml")); } catch { /* 설정이 없는 홈도 기본값은 같다 */ }
      const disablesFork = (text) => /\b(?:preserve_fork_prefix["']?\s*=\s*false|disable_native_tools["']?\s*=\s*true)\b/
        .test(String(text).replace(/^[ \t]*#.*$/gm, ""));
      if (disablesFork(config)) return false;
      for (const file of io.projectConfigs?.(payload?.cwd) ?? []) {
        try { if (disablesFork(io.readText(file))) return false; }
        catch (err) { if (err.code !== "ENOENT" && err.code !== "ENOTDIR") return false; }
      }
      if (meta.multi_agent_version != null) return meta.multi_agent_version === "v2" || meta.multi_agent_version === "v3";
      if (/^\[features\.multi_agent_v2\][ \t]*\r?\n[ \t]*enabled[ \t]*=[ \t]*true\b/m.test(config)) return true;
      const model = String(payload?.model ?? "").trim();
      if (!model) return false;
      let cache = null;
      try { cache = JSON.parse(String(io.readText(j(home, "models_cache.json")) || "")); } catch { return false; }
      const entry = (Array.isArray(cache?.models) ? cache.models : []).find((x) => x && x.slug === model);
      return entry?.multi_agent_version === "v2" || entry?.multi_agent_version === "v3";
    },
    // 사람이 대화하지 않는 실행인가(#4219) — `codex exec` 는 부모 턴이 끝나면 곧바로 내려가 늦게 끝나는 fork 가 끊긴다(#4201 §11-4).
    //  훅 env 는 세션 스냅샷이라 표지가 없고, 대화 파일(transcript_path) 첫 줄 session_meta 가 말해 준다(0.154.0 실측):
    //  TUI = originator `codex-tui`·source `cli`, exec = `codex_exec`·`exec`. 첫 줄은 약 18KB 지만 두 키는 앞 400바이트 안에 있다.
    //  대화 파일이 없거나 못 읽거나 session_meta 가 아니면 **헤드리스로 본다**(`codex exec --ephemeral` 은 대화 파일을 안 남긴다 —
    //   그 실행에 fork 를 권하면 부모와 함께 끊겨 기록이 사라진다).
    headless: (payload, _env, readHead) => {
      const t = typeof payload?.transcript_path === "string" ? payload.transcript_path : "";
      let head = "";
      try { head = t ? String(readHead(t) || "") : ""; } catch { head = ""; }
      if (!/"type"\s*:\s*"session_meta"/.test(head)) return true;
      return /"originator"\s*:\s*"codex_exec"/.test(head) || /"source"\s*:\s*"exec"/.test(head);
    },
    // ⚠ command 는 **문자열**, args 는 배열(0.142.0 실측). 배열을 넣으면 config.toml 전체가 로드 실패한다.
    mcp: { style: "toml-table", commandShape: "string+args" },
    autoApprove: { kind: "toml-approval", key: (_s, tool) => tool },
    contextEnvelope: "json",               // SessionStart 는 JSON 봉투 필수(raw 는 무시된다)
    // 러너 상한 — user-install CODEX_RUNNER_EVENTS 의 timeout 과 같은 값이다(그쪽을 바꾸면 여기도, #5034).
    runnerCapMs: { UserPromptSubmit: 15000, SessionStart: 10000, PreToolUse: 15000 },
    // 우리가 같은 세션에 «다시 읽어라» 신호를 주지 않는다는 뜻이다. ⚠ 0.172 codex 는 스스로 스킬 폴더를 감시해 재시작 없이 반영한다
    //  (app-server SkillsWatcher — 10초 스로틀 뒤 캐시 비우고 다음 턴에 스킬 목록을 다시 싣는다. TUI·exec 도 같은 in-process app-server, #6302
    //  소스 확인). 그래서 «재시작해야 반영»은 0.172 기준으로 틀린 말이다. 그래도 false 로 둔다 — true 면 session-preload·sync 가
    //  `reloadSkills:true` 를 SessionStart 출력에 싣는데, codex 의 SessionStart hookSpecificOutput 스키마는 additionalProperties:false
    //  (hookEventName·additionalContext 만)라 출력이 통째로 거부될 수 있다. 서브에이전트(agents/*.toml)의 세션 중 반영은 미확인.
    reloadAssets: false,
    // #1884 실측(0.149.1 스텁모델 E2E): 편집이 모델 계열에 따라 두 얼굴이다 — gpt-5.4 는 apply_patch **툴**로,
    //  gpt-5.6(현 기본)·미상 모델은 셸 명령 `apply_patch <<'EOF' …` 로 온다(tool_name=Bash). 툴명 목록(edit)만 보면
    //  5.6 세션의 편집이 전부 '셸'로 분류돼 기록 인정·편집 게이트가 조용히 빠진다 → 셸 명령 형태를 이 축이 답한다.
    editShellRe: "^\\s*apply_patch\\b",
    // codex 에 없는 것: Notification(승인 대기는 PermissionRequest). SessionEnd 는 **0.149.1 부터 발화**(#1884 실측 —
    //  0.142 는 그 config 키를 조용히 무시하므로 배선해도 안전). codex 에만 있는 것: PermissionRequest · SubagentStart
    //  (후자는 서버 org_hook event 허용목록에 없어 러너 배선 대상이 아니다 — #1475 CODEX_RUNNER_EVENTS 주석 참조).
    events: ["SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SubagentStop", "PreCompact", "PostCompact"],
  },

  opencode: {
    id: "opencode",
    label: "OpenCode",
    bin: "opencode",
    // 설치(#2255) — ⚠ **윈도우 공식 셸 설치기가 없다**(opencode.ai/install.ps1·.cmd 둘 다 404 실측).
    //  공급사가 제시하는 윈도우 경로는 npm·choco·scoop 뿐이고, 그중 우리가 전제할 수 있는 건 npm 하나다
    //  (부트스트랩이 Node 를 확보하므로 — #355). 그래서 윈도우만 형태가 다르다. 무결성 검증은 양쪽 다 없다.
    install: {
      docs: "https://opencode.ai/docs/",
      // wiresPath:false — 설치기는 **이미 있는** 셸 시작 파일(.zshrc·.zshenv)에만 PATH 를 적는다. 새 macOS 계정엔
      //  .zshrc 가 없어 PATH 가 안 잡힌다(2026-11-22 격리 홈 실측: «No config file found for zsh»). 우리가 wireLocalBinPath 로 잇는다.
      posix: { cmd: "curl -fsSL https://opencode.ai/install | bash", shell: "sh", binDir: (HOME) => j(HOME, ".opencode", "bin"), wiresPath: false, integrity: null },
      win: { cmd: "npm install -g opencode-ai", shell: "powershell", requires: "npm", binDir: null, wiresPath: true, integrity: null },
    },
    // ⚠ `~/.opencode/` 가 아니다 — XDG 규약. 실측(번들 소스): `XDG_CONFIG_HOME || homedir()/.config` + 앱이름,
    //  그리고 이 계산은 **플랫폼 무관**이다(Windows 에서도 APPDATA 가 아니라 `%USERPROFILE%\.config\opencode`).
    //  ⚠ XDG_CONFIG_HOME 을 설정한 사용자에게 이걸 무시하면 우리는 `~/.config/opencode` 에 쓰고 opencode 는
    //   다른 곳을 봐서 **어댑터가 영영 로드되지 않는다**(에러도 안 난다 — 그냥 훅이 안 돈다).
    // ⚠ LIVELY_HOME(샌드박스 격리)이 설정된 경우엔 XDG_CONFIG_HOME 을 **따르지 않는다.** LIVELY_HOME 은
    //  "이 프로세스의 홈을 여기로 봐라"는 계약인데, XDG 가 그걸 뚫으면 격리가 새어 **테스트가 실 환경을
    //  오염시킨다**(실측: `lively status`/`install` 을 돌리는 테스트가 XDG 아래에 opencode 설정을 만들었다).
    //  실사용에선 LIVELY_HOME 이 없으므로 종전대로 XDG 를 존중한다.
    home: (HOME, env = process.env) => j(env.LIVELY_HOME ? j(HOME, ".config") : (env.XDG_CONFIG_HOME || j(HOME, ".config")), "opencode"),
    configFile: (home) => j(home, "opencode.json"),
    configFormat: "json",
    // 훅이 command 등록이 아니라 **파일로 놓는 JS 모듈**이다 — claude·codex 와 다른 배선 방식.
    wiring: "plugin-file",
    pluginDir: (home) => j(home, "plugin"),
    assets: {
      // 스킬은 오픈표준이라 claude 와 같은 파일. 에이전트·커맨드는 **파일 형태만** 같고 frontmatter 스키마가 다르다.
      //  ⚠ claude frontmatter 를 그대로 넘기면 opencode 가 `Configuration is invalid` 로 거부하고,
      //   그러면 **그 파일 하나 때문에 스킬까지 통째로 안 로드된다**(실측: 에이전트 1개 → 스킬 25개가 0개로).
      //   codex 의 `model`·`tools` 미이식과 같은 판단이며, opencode 는 피해가 그 파일 밖으로 번진다는 게 다르다.
      skill: { root: (h) => j(h, "skill"), dir: true, ext: "", compose: "markdown" },
      subagent: { root: (h) => j(h, "agent"), dir: false, ext: ".md", compose: "opencode-agent" },
      command: { root: (h) => j(h, "command"), dir: false, ext: ".md", compose: "opencode-command" },
    },
    tools: {
      // ⚠ 전부 **소문자**다. claude 의 `Edit|Write|…` 정규식은 여기서 한 번도 안 걸린다(조용한 무력화).
      edit: ["edit", "write"],
      shell: ["bash"],
      read: ["read", "grep", "glob"],
      skill: ["skill"],                    // Skill 툴이 있다 → codex 에서 못 열던 spec-blind tracker 가 여기선 산다
      fork: [],                            // task 툴은 자식에게 프롬프트만 넘긴다(부모 이력 없음 — #4201 §2-3) → 기록 fork 대상 아님
      // ⚠ MCP 툴 이름이 `<server>_<tool>` 이다(실측: lively_whoami). `mcp__lively__.*` 는 절대 안 걸린다.
      mcp: (server, tool = "") => `${server}_${tool}`,
      mcpMatcher: (server) => `${server}_.*`,
    },
    // ⚠ command 는 **항상 배열**, type 필수 — codex 와 정반대다.
    mcp: { style: "json-object", commandShape: "array", typeKey: true },
    autoApprove: { kind: "config-permission", key: (server, tool) => `${server}_${tool}` },
    // 정적 컨텍스트는 AGENTS.md/instructions 로 싣는다 — system.transform 은 **매 요청** 돌아 토큰이 반복된다.
    contextEnvelope: "file",
    runnerCapMs: 15000,                    // 러너 상한 — opencode-plugin.js 의 runner timeout(SIGKILL)과 같은 값(#5034)
    contextFile: (home) => j(home, "AGENTS.md"),
    reloadAssets: false,                   // 기동 시 1회 로드, hot-reload 없음
    headless: () => true,                  // 판별 수단 미실측(#4219) — 모르면 참. fork 축도 비어 있어 기록 fork 를 권할 일이 없다
    // 플러그인 훅 이름으로의 매핑(러너 배선이 아니라 어댑터가 구독할 자리).
    events: ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "PreCompact", "PostCompact"],
    eventMap: {
      SessionStart: "event:session.created",
      UserPromptSubmit: "chat.message",
      PreToolUse: "tool.execute.before",
      PostToolUse: "tool.execute.after",
      Stop: "event:session.idle",
      PreCompact: "experimental.session.compacting",
      PostCompact: "experimental.compaction.autocontinue",
      // SessionEnd 대응물 없음(codex 와 같은 갭) · 승인대기는 permission.ask
      PermissionRequest: "permission.ask",
    },
  },

  antigravity: {
    id: "antigravity",
    label: "Antigravity CLI",
    bin: "agy",
    // 설치(#2255) — Go 단일 바이너리(Node 불요). 이미 있으면 설치기가 **exit 0 으로 비켜선다**(자가 업데이트에 위임)
    //  → 재호출이 안전하다. 셸 환경 구성은 내려받은 바이너리의 `agy install` 이 이어받는다.
    //  ⚠ 공식 문서가 말하는 `--skip-path`·`--skip-aliases` 는 **실제 스크립트에 없다**(-d/--dir·-h 뿐, 실측).
    install: {
      docs: "https://antigravity.google/docs/cli/install/",
      // wiresPath:false — `agy install` 은 **이미 있는** .zshrc 에만 PATH 를 적는다. 새 macOS 계정엔 없어 안내만 찍고
      //  끝난다(2026-11-22 격리 홈 실측: «not present in your active PATH… manually add it»). 우리가 wireLocalBinPath 로 잇는다.
      posix: { cmd: "curl -fsSL https://antigravity.google/cli/install.sh | bash", shell: "sh", binDir: (HOME) => j(HOME, ".local", "bin"), wiresPath: false, integrity: "sha512" },
      win: { cmd: "irm https://antigravity.google/cli/install.ps1 | iex", shell: "powershell", binDir: (HOME, env = process.env) => j(env.LOCALAPPDATA || j(HOME, "AppData", "Local"), "agy", "bin"), wiresPath: true, integrity: "sha512" },
    },
    // `~/.gemini` — env 경로 오버라이드 **없음**(agy 1.1.13 실측: $HOME 만 본다. XDG 무관 — opencode 와 다르다).
    //  글로벌 커스터마이제이션 루트는 <home>/config (skills/·agents/·workflows/·plugins/·hooks.json·mcp_config.json).
    home: (HOME) => j(HOME, ".gemini"),
    // 진단·배선 판정 대상 = CLI 승인 설정(permissions.allow). 훅·MCP 는 플러그인 디렉터리에 있다(아래 pluginDir).
    configFile: (home) => j(home, "antigravity-cli", "settings.json"),
    configFormat: "json",
    // 배선 방식 4번째(plugin-dir): MCP·룰은 **우리 소유 플러그인 디렉터리**(비파괴가 구조로 보장),
    //  ⚠ 훅만은 글로벌 `<home>/config/hooks.json` 에 top-level 키("lively") 단위 비파괴 머지다 —
    //  문서는 플러그인 hooks.json 도 읽는다지만 실기기(1.1.13) 훅 스캐너는 글로벌 루트·워크스페이스만 봤다(#1689 E2E).
    wiring: "plugin-dir",
    pluginDir: (home) => j(home, "config", "plugins", "lively"),
    assets: {
      // 스킬은 Agent Skills 오픈표준 = claude 와 같은 파일(#1689 실측: 글로벌 skills/ 광고 확인).
      // ⚠ opencode 와 달리 `~/.claude/skills` 자동 로드가 **없다** — antigravity 자리에 별도 materialize 필수.
      skill: { root: (h) => j(h, "config", "skills"), dir: true, ext: "", compose: "markdown" },
      // 서브에이전트는 **디렉터리형인데 엔트리 파일명이 agent.md** 다(skills 의 SKILL.md 와 다름 — dirFile 축).
      subagent: { root: (h) => j(h, "config", "agents"), dir: true, ext: "", dirFile: "agent.md", compose: "antigravity-agent" },
      // 커맨드 등가 = workflows/*.md — `/이름` 으로 호출된다(#1689 실측: print 모드 포함).
      command: { root: (h) => j(h, "config", "workflows"), dir: false, ext: ".md", compose: "antigravity-workflow" },
    },
    tools: {
      // 실측(#1689 · 1.1.13): 신규 파일 생성 = write_to_file. replace_file_content 는 바이너리 강정황(발화 미실측).
      //  ⚠ 스텝타입 유도 목록(propose_code 등)에 없는 이름이었다 — 툴 이름은 실측만 믿는다.
      //  1.4.12 부터 write_file · edit_file · read_file 로 바뀌었다(#6950 실측). 멤버마다 판이 달라 옛 이름도 함께 둔다.
      edit: ["write_to_file", "replace_file_content", "write_file", "edit_file"],
      shell: ["run_command"],
      read: ["view_file", "read_file", "grep_search", "list_dir"],
      skill: [],                           // 전용 Skill 툴 없음 — 스킬 본문은 view_file(IsSkillFile) 로 읽는다
      fork: [],                            // invoke_subagent 는 설정 상속이지 대화 상속이 아니다(#4201 §2-4) → 기록 fork 대상 아님
      // ⚠ antigravity 의 MCP 호출은 이름이 전부 `call_mcp_tool` 이고 서버·툴은 args(ServerName/ToolName)에 온다
      //  — 이름 접두어 파싱이 원리적으로 불가하다. **어댑터(antigravity-adapter.mjs)가 args 를 읽어
      //  `mcp__<server>__<tool>`(claude 형)로 정규화한 뒤** 러너에 넘기므로, 표의 mcp 축은 claude 형이다.
      //  이 정규화 계약은 antigravity-adapter.test.mjs 가 고정한다.
      mcp: (server, tool = "") => `mcp__${server}__${tool}`,
      mcpMatcher: (server) => `mcp__${server}__.*`,
    },
    // MCP 는 플러그인 디렉터리의 mcp_config.json 파일로 등록(파일이 통째로 우리 것 — 머지 불요).
    //  스키마: command=**문자열** + args=배열(codex 형과 같고 opencode 의 command 배열과 다름) 또는 serverUrl.
    mcp: { style: "plugin-mcp-file", commandShape: "string+args" },
    // 승인은 CLI settings.json 의 permissions.allow — 규칙 문법이 `mcp(<server>/<tool>)` 다(와일드카드 `*` 성립, #1689 실측).
    autoApprove: { kind: "agy-settings-allow", key: (server, tool) => `mcp(${server}/${tool || "*"})` },
    // 정적 컨텍스트는 플러그인 rules/AGENTS.md 로 싣는다(네이티브 로드·경로 dedup — opencode 의 file 봉투와 동형).
    //  PreInvocation injectSteps 는 **매 모델 호출마다** 발화라 org-context 를 싣기에 부적합(#1689 실측).
    contextEnvelope: "file",
    runnerCapMs: 15000,                    // 러너 상한 — antigravity-adapter.mjs 의 runner timeout(SIGKILL)과 같은 값(#5034)
    contextFile: (home) => j(home, "config", "plugins", "lively", "rules", "AGENTS.md"),
    reloadAssets: false,                   // hot-reload 미확인(#1689) — 보수적으로 false
    headless: () => true,                  // 판별 수단 미실측(#4219) — 모르면 참. fork 축도 비어 있어 기록 fork 를 권할 일이 없다
    // 러너 배선 대상 — agy 훅 이벤트는 5종뿐(PreToolUse·PostToolUse·PreInvocation·PostInvocation·Stop).
    //  UserPromptSubmit·SessionEnd 등가물 없음(정직 표기). SessionStart 는 PreInvocation 의 invocationNum==0 판정.
    events: ["SessionStart", "PreToolUse", "PostToolUse", "Stop"],
    eventMap: {
      SessionStart: "PreInvocation#0",     // invocationNum==0 인 PreInvocation — 어댑터가 판정
      PreToolUse: "PreToolUse",
      PostToolUse: "PostToolUse",
      Stop: "Stop",
    },
  },

  grok: {
    id: "grok",
    label: "Grok Build",
    bin: "grok",
    // 설치(#2255) — 양쪽 다 공식 설치기가 있고 PATH 도 스스로 심는다(POSIX rc · Windows User PATH).
    //  ⚠ 무결성 검증이 없다(sh·ps1 양쪽 모두 — 실측). 동의 화면이 이 사실을 숨기지 않는다.
    install: {
      docs: "https://docs.x.ai/build/overview",
      posix: { cmd: "curl -fsSL https://x.ai/cli/install.sh | bash", shell: "sh", binDir: (HOME) => j(HOME, ".grok", "bin"), wiresPath: true, integrity: null },
      win: { cmd: "irm https://x.ai/cli/install.ps1 | iex", shell: "powershell", binDir: (HOME) => j(HOME, ".grok", "bin"), wiresPath: true, integrity: null },
    },
    // `$GROK_HOME` > `~/.grok` — XDG 무관(1.0.3 소스 전수 grep 0건, [[grok-harness-spec-1701]] §2-1).
    //  ⚠ grok 쪽은 OnceLock 메모이즈라 프로세스 시작 전에 env 가 놓여 있어야 한다(런타임 변경 무효).
    //  ⚠ LIVELY_HOME(샌드박스 격리)이 설정되면 GROK_HOME 을 따르지 않는다 — opencode 의 XDG 와 같은 계약:
    //   개발자 실환경의 GROK_HOME 이 테스트 격리를 뚫으면 테스트가 실 grok 홈을 오염시킨다.
    home: (HOME, env = process.env) => (env.LIVELY_HOME ? j(HOME, ".grok") : (env.GROK_HOME || j(HOME, ".grok"))),
    configFile: (home) => j(home, "config.toml"),
    configFormat: "toml",
    // 배선 방식: 훅은 **우리 소유 JSON 파일**(<home>/hooks/lively-grok.json — 파일이 통째로 우리 것이라
    //  비파괴가 구조로 보장, opencode plugin-file 과 동형) + MCP·permission·compat 는 config.toml 센티넬 머지.
    //  ⚠ 훅 파일은 **심링크 금지·복사만** — grok 은 정규 파일·비심링크·nlink==1 만 로드하고(무음 스킵),
    //   샌드박스 프로파일은 심링크 grok 홈이면 기동 자체를 거부한다(#1701 실측).
    wiring: "hook-file",
    hooksDir: (home) => j(home, "hooks"),
    assets: {
      // 스킬은 Agent Skills 오픈표준 = claude 와 같은 파일. grok 파서는 3중 fail-soft 라 불량 스킬이
      //  이웃을 못 죽인다(opencode 와 정반대 — 그래도 이식 최소셋 규칙은 유지). 동명이면 네이티브가
      //  ~/.claude/skills compat 사본을 이긴다(실측) — materialize 해도 중복 표시가 안 생긴다.
      skill: { root: (h) => j(h, "skills"), dir: true, ext: "", compose: "markdown" },
      // 서브에이전트는 md frontmatter(관용 파서 실측)지만 claude 의 model 슬러그·tools 의 런타임 의미는
      //  미실측 — codex·opencode·antigravity 와 같은 판단으로 이식 가능 최소셋(name·description·본문)만 넘긴다.
      //  ⚠ ~/.claude/agents compat 는 없다(compat 의 agents 셀은 지침 파일용) — grok 자리 materialize 필수.
      subagent: { root: (h) => j(h, "agents"), dir: false, ext: ".md", compose: "grok-agent" },
      // 커맨드 = commands/*.md flat — claude 레거시 레이아웃 그대로, frontmatter(description)도 해석(실측).
      command: { root: (h) => j(h, "commands"), dir: false, ext: ".md", compose: "markdown" },
    },
    tools: {
      // 실측(#1701 스텁 E2E 요청 body + xai-grok-agent/src/config.rs): 편집은 search_replace(+별도 write 툴).
      edit: ["search_replace", "write"],
      // 내부 id run_terminal_cmd 를 클라이언트 노출명으로 리네임한 것 — matcher·페이로드 둘 다 이 이름이다.
      shell: ["run_terminal_command"],
      read: ["read_file", "grep", "list_dir"],
      skill: ["skill"],
      fork: [],                            // spawn_subagent 자식은 자기 컨텍스트로 시작한다(#4201 §2-5) → 기록 fork 대상 아님
      // ⚠ MCP 툴명 = `<server>__<tool>` (mcp__ 접두 **없음** — 실측 lively__whoami). grok 훅 matcher 엔
      //  claude 형 `mcp__…` 재작성이 **없다**(permission rules 전용) — mcp__lively__.* 를 쓰면 영영 안 걸린다.
      mcp: (server, tool = "") => `${server}__${tool}`,
      mcpMatcher: (server) => `${server}__.*`,
    },
    // MCP 는 config.toml [mcp_servers.<name>] — command **문자열** + args 배열 + env 테이블(codex 와 같은 형).
    mcp: { style: "toml-table", commandShape: "string+args" },
    // 승인은 config.toml [permission] allow 배열 — 규칙 문법이 `MCPTool(<server>__<tool>)` 다(glob `*` 성립).
    //  참고: ~/.claude/settings.json 의 `mcp__lively__*` 도 compat 로 읽혀 재작성되지만, compat off 사용자를
    //  위해 네이티브 명시가 정본이다.
    autoApprove: { kind: "grok-permission-allow", key: (server, tool) => `MCPTool(${server}__${tool || "*"})` },
    // SessionStart·UserPromptSubmit stdout 은 **무시**된다(관측 전용 — 실측) — 훅 stdout 주입 채널이 없다.
    //  정적 컨텍스트는 <home>/rules/*.md 가 전 프로젝트 글로벌로 항상 스캔되는 걸 쓴다(세션 시스템 프롬프트 1회).
    contextEnvelope: "file",
    runnerCapMs: 15000,                    // 러너 상한 — grok-adapter.mjs 의 runner timeout(SIGKILL)과 같은 값(#5034)
    contextFile: (home) => j(home, "rules", "lively.md"),
    reloadAssets: true,                    // 스킬 핫리로드 실측·문서 확인(수 초 내 반영 — 에이전트·커맨드는 미확인)
    headless: () => true,                  // 판별 수단 미실측(#4219) — 모르면 참. fork 축도 비어 있어 기록 fork 를 권할 일이 없다
    // grok 은 15이벤트 중 우리 표준 10종이 **claude 와 같은 이름으로 1:1** 존재한다(eventMap 불요).
    //  전부 fail-open(차단은 PreToolUse deny · Stop/SubagentStop block 뿐 — antigravity 의 fail-closed 와 정반대).
    events: ["SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SubagentStop", "Notification", "PreCompact", "PostCompact"],
  },

  cursor: {
    id: "cursor",
    label: "Cursor",
    // 바이너리는 cursor-agent 다(#4927). 공식 설치기가 `agent` 별칭도 걸지만 그 이름은 너무 일반적이라(grok 도 ~/.grok/bin/agent)
    //  감지·실행에 쓰지 않는다. ⚠ IDE 만 쓰는 사람은 PATH 에 이게 없다 — 감지는 디스크(~/.cursor · 윈도우 Cursor 가 WSL 로
    //  붙는 홈이면 ~/.cursor-server, #5041)로도 한다(kit/cli/lively.mjs detectHarnesses · kit/hooks/self-update.mjs harnessState).
    bin: "cursor-agent",
    // 설치(#2255 축, 2026-10-20 스크립트 본문 실측): POSIX 는 ~/.local/share/cursor-agent/versions/<v> 에 풀고 ~/.local/bin 에
    //  심링크만 건다 — rc 는 **안 건드린다**(안내문만 찍는다) → wiresPath:false 라 우리가 심는다. 윈도우는
    //  %LOCALAPPDATA%\cursor-agent 에 깔고 User PATH 를 스스로 잡는다. 양쪽 다 체크섬 검증이 없다(동의 화면이 숨기지 않는다).
    install: {
      docs: "https://cursor.com/docs/cli/installation",
      posix: { cmd: "curl https://cursor.com/install -fsS | bash", shell: "sh", binDir: (HOME) => j(HOME, ".local", "bin"), wiresPath: false, integrity: null },
      win: { cmd: "irm 'https://cursor.com/install?win32=true' | iex", shell: "powershell", binDir: (HOME, env = process.env) => j(env.LOCALAPPDATA || j(HOME, "AppData", "Local"), "cursor-agent"), wiresPath: true, integrity: null },
    },
    // `~/.cursor` 고정 — hooks.json·mcp.json·skills·agents·commands 는 env 오버라이드가 없다(번들 실측: homedir()/.cursor).
    //  CLI 승인 설정(cli-config.json)만 다른 자리다 → autoApprove.file(cursorCliConfigDir) 축.
    home: (HOME) => j(HOME, ".cursor"),
    // 진단·배선 판정 대상 = 사용자 훅 파일. ⚠ 이 파일은 **사용자와 공유**다 — 한 항목만 잘못돼도(version 누락·모르는 이벤트
    //  이름·문자열 속 `//` 까지 — 주석 제거가 순진하다) Cursor 가 **파일 전체를 버린다**(번들 실측). 설치기는 우리 엔트리만 넣는다.
    configFile: (home) => j(home, "hooks.json"),
    configFormat: "json",
    // 배선 방식 6번째(hooks-json): 공유 훅 파일에 우리 엔트리(command 가 cursor-adapter.mjs 를 가리키는 것)만 비파괴 머지.
    wiring: "hooks-json",
    assets: {
      // 스킬은 오픈표준 = claude 와 같은 파일. 같은 이름이면 ~/.cursor/skills 가 ~/.claude/skills(compat) 사본을 이겨 하나만 보인다
      //  (번들 실측 — 키가 설정 폴더를 무시한다). 스킬 하나의 frontmatter 결함은 그 스킬만 빠진다(이웃 무해).
      skill: { root: (h) => j(h, "skills"), dir: true, ext: "", compose: "markdown" },
      // 서브에이전트 = md frontmatter(name·description·model·tools·readonly·is_background). 이식 최소셋(name·description·본문)만.
      //  ⚠ CLI 2026.10.19 는 **워크스페이스 .cursor/agents 만** 읽는다(사용자 자리 미지원 — 번들 실측). ~/.cursor/agents 는 IDE 문서의
      //   사용자 자리라 거기 둔다(CLI 갭은 정직 표기 — 지식 cursor-harness-judgment-4927).
      subagent: { root: (h) => j(h, "agents"), dir: false, ext: ".md", compose: "cursor-agent" },
      // 커맨드 = commands/*.md — ⚠ **frontmatter 를 해석하지 않는다**(파일 전문이 프롬프트·첫 줄이 제목 — 번들 실측).
      //  claude 의 YAML 을 그대로 두면 제목이 `---` 가 되고 YAML 이 프롬프트로 샌다 → 전용 컴포저.
      command: { root: (h) => j(h, "commands"), dir: false, ext: ".md", compose: "cursor-command" },
    },
    tools: {
      // ⚠ **어댑터가 번역한 뒤의 이름**이다(cursor-adapter.mjs TOOL_MAP — antigravity 의 MCP 정규화와 같은 규약):
      //  Cursor 의 Write(편집도 전문 쓰기로 온다)·Shell→Bash·Read·Grep 은 입력 모양이 claude 와 같아 claude 이름으로 넘긴다
      //  → claude 이름으로 쓴 조직 훅이 고치지 않고 걸린다. Cursor 원래 이름은 페이로드 cursor_tool_name 에 남는다.
      edit: ["Write"],
      shell: ["Bash"],
      read: ["Read", "Grep"],
      skill: [],                           // 전용 Skill 툴 없음(스킬은 슬래시·자동 첨부)
      fork: [],                            // Task 서브에이전트는 제 컨텍스트로 시작한다 → 기록 fork 대상 아님
      // MCP 는 훅에 `MCP:<툴>`(서버 없음)로 온다 — 어댑터가 beforeMCPExecution 의 mcp_server_name 으로 claude 형으로 정규화한다.
      mcp: (server, tool = "") => `mcp__${server}__${tool}`,
      mcpMatcher: (server) => `mcp__${server}__.*`,
    },
    headless: () => true,                  // 판별 수단 미실측(#4219) — 모르면 참. fork 축도 비어 있어 기록 fork 를 권할 일이 없다
    // MCP 는 ~/.cursor/mcp.json 의 mcpServers — command **문자열** + args 배열 + env(+type "stdio"). ⚠ 한 항목만 틀려도
    //  (env 값이 숫자 등) **파일의 모든 서버가 사라진다**(번들 실측) — 우리 항목은 문자열만 싣는다.
    mcp: { style: "cursor-mcp-json", commandShape: "string+args", typeKey: true },
    // 승인 — CLI 는 cli-config.json permissions.allow 의 `Mcp(<server>:<tool>)`(글롭 `*` 성립, 소문자 비교 — 번들 실측).
    //  ⚠ IDE 의 승인 허용목록은 파일 표면이 없고, 훅의 permission:"allow" 는 승인 창을 **건너뛰지 않는다**(번들 실측) → IDE 는 ⚠.
    autoApprove: { kind: "cursor-cli-allow", key: (server, tool) => `Mcp(${server}:${tool || "*"})`, file: (HOME, env = process.env) => j(cursorCliConfigDir(HOME, env), "cli-config.json") },
    // 컨텍스트는 훅 출력이다 — 러너는 JSON 봉투(hookSpecificOutput.additionalContext)로 내고 어댑터가 additional_context 로 옮긴다.
    //  sessionStart 는 첫 턴이 기다리고 상한이 없다(정본 자리) · beforeSubmitPrompt·postToolUse 는 1만 자 초과 시 통째 버림(어댑터가 자른다).
    contextEnvelope: "json",
    runnerCapMs: 15000,                    // 러너 상한 — cursor-adapter.mjs 의 T.runner 와 같은 값(#5034)
    reloadAssets: false,                   // CLI 는 스킬 감시자가 없다(번들 실측 — 새 세션부터)
    // 러너 배선 대상. Notification·PermissionRequest 등가물이 없다(승인 대기 «확인 필요» 보고 불가 — agy·grok 과 같은 갭).
    events: ["SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SubagentStop", "PreCompact"],
    eventMap: {
      SessionStart: "sessionStart",        // 새 대화에서만 발화(재개 X — 실측)
      SessionEnd: "sessionEnd",
      UserPromptSubmit: "beforeSubmitPrompt",
      PreToolUse: "preToolUse|beforeMCPExecution",   // MCP 는 서버가 실린 beforeMCPExecution 이 org 훅 자리
      PostToolUse: "postToolUse",
      Stop: "stop",
      SubagentStop: "subagentStop",
      PreCompact: "preCompact",
    },
  },
};

// ── 파생 헬퍼 — 호출부가 표를 직접 뒤지지 않게 한다(분기가 다시 흩어지는 걸 막는 자리) ──

export function harness(id) {
  return HARNESS[HARNESS_IDS.includes(id) ? id : "claude"];
}

// 설치 계획(#2255) — "이 하네스를 이 OS 에서 어떻게 깔까" 를 표에서 한 덩이로 뽑아 준다.
//  ⚠ **harness() 를 쓰지 않는다.** 그쪽은 모르는 id 를 claude 로 폴백하는데(표 조회의 종전 규약),
//   설치에서 그러면 오타 하나가 «남의 기계에 엉뚱한 소프트웨어를 깐다» 가 된다. 여기선 모르면 null 이다.
//  반환: null(모르는 하네스) · { cmd: null, docs } (그 OS 엔 공급사 무인 경로 없음 → 호출부는 안내로) ·
//        { cmd, shell, env, binDir, wiresPath, integrity, requires, … } (실행 가능)
//  ⚠ 옵션 키는 `homeDir` 이다(`HOME` 이 아니다) — 이건 **인자**이지 자식 프로세스 env 가 아닌데,
//   `HOME:` 리터럴은 테스트 격리 린트 R1(윈도우 격리 무효 탐지)의 신호라 오탐을 부른다. 이름으로 가른다.
export function installPlanFor(id, { platform = process.platform, homeDir = "", env = process.env } = {}) {
  const h = HARNESS_IDS.includes(id) ? HARNESS[id] : null;
  if (!h) return null;
  const base = { id: h.id, label: h.label, bin: h.bin, docs: h.install?.docs || "" };
  const spec = h.install?.[platform === "win32" ? "win" : "posix"];
  if (!spec || !spec.cmd) return { ...base, cmd: null };
  return {
    ...base,
    cmd: spec.cmd,
    shell: spec.shell,
    env: spec.env || null,
    // binDir 은 «설치 직후 이 프로세스 PATH 에 얹을 자리». null 인 칸이 정상적으로 존재한다
    //  (윈도우 opencode = npm 전역이라 자리가 npm prefix 에 달렸다 — 우리가 단정하면 틀린다).
    binDir: typeof spec.binDir === "function" ? spec.binDir(homeDir, env) : null,
    wiresPath: !!spec.wiresPath,
    integrity: spec.integrity ?? null,
    requires: spec.requires || null,
  };
}

// 자산 배치 — sync-harness-assets.placement() 가 쓰던 분기를 대체한다.
//  반환 { file, root, skillDir? } 또는 null(그 하네스가 이 종류를 지원 안 함).
export function placementFor(id, kind, assetId, HOME, env = process.env) {
  const h = harness(id);
  const spec = h.assets[kind];
  if (!spec) return null;
  const home = h.home(HOME, env);
  const root = spec.root(home);
  // 디렉터리형 자산의 엔트리 파일명은 기본 SKILL.md(스킬 표준). antigravity 서브에이전트처럼 다른 이름
  //  (agents/<n>/agent.md)이면 표의 dirFile 축이 답한다 — 파일명을 여기 하드코딩하면 그 하네스에서만 조용히 빗나간다.
  if (spec.dir) return { file: j(root, assetId, spec.dirFile || "SKILL.md"), skillDir: j(root, assetId), root };
  return { file: j(root, `${assetId}${spec.ext}`), root };
}

// 자산 스캔 디렉터리 — assetDirs() 가 쓰던 [kind, root, isDir, ext] 튜플.
//  ⚠ placementFor 와 **같은 표**에서 나오므로 둘이 어긋날 수 없다(종전엔 두 함수가 따로 하드코딩돼 어긋날 수 있었다).
export function assetDirsFor(id, HOME, env = process.env) {
  const h = harness(id);
  const home = h.home(HOME, env);
  return Object.entries(h.assets).map(([kind, spec]) => [kind, spec.root(home), spec.dir, spec.ext]);
}

// 회수(prune) 안전 검사에 쓰는 자산 디렉터리 이름 집합 — removeAsset 의 경로 화이트리스트가 표에서 파생된다.
//  종전엔 정규식에 `(skills|agents|commands|prompts)` 를 손으로 적어, 새 하네스의 디렉터리명을 빠뜨리면
//  회수가 조용히 안 돌아 '중앙에서 지운 자산이 멤버 디스크에 영원히 남는' 결함이 됐다.
export function assetDirNames() {
  const names = new Set();
  for (const id of HARNESS_IDS) {
    for (const spec of Object.values(HARNESS[id].assets)) {
      // home 을 빈 문자열로 넘기면 j() 의 filter(Boolean) 이 그 자리를 지워 디렉터리명만 남는다.
      const r = spec.root("");
      names.add(r.split(/[/\\]/).pop());
      for (const old of spec.legacy ?? []) names.add(old.root("").split(/[/\\]/).pop());
    }
  }
  return names;
}

// 툴 이름 → matcher 정규식. 하네스마다 이름도 대소문자도 다르므로 **문자열 리터럴을 코드에 박지 않는다**.
export function toolMatcher(id, group) {
  const list = harness(id).tools[group] || [];
  return list.length ? list.join("|") : null;      // null = 그 하네스엔 해당 툴이 없다(배선하지 않는다)
}

// MCP 서버 툴 matcher(우리 서버 호출 관측용).
export function mcpMatcher(id, server = "lively") {
  return harness(id).tools.mcpMatcher(server);
}

// 셸 명령으로 오는 파일 편집(#1884) — codex 0.149.1 + gpt-5.6 계열은 apply_patch 를 **툴이 아니라 셸 명령**으로 낸다
//  (tool_name=Bash · tool_input.command="apply_patch <<'EOF' …"). 툴명(edit 축)만 보면 그 세션의 편집이 전부 '셸'로
//  분류돼 작업 인정(.worked)·편집 게이트가 조용히 빠진다. 표의 editShellRe 축이 있는 하네스에서만 참이 될 수 있다.
//  ⚠ 하네스가 `apply_patch` 라는 **툴**을 낼 때(gpt-5.4 계열)는 edit 축이 잡는다 — 둘은 배타가 아니라 보완이다.
export function isShellEdit(id, toolName, toolInput) {
  const h = harness(id);
  if (!h.editShellRe || !(h.tools.shell || []).includes(String(toolName || ""))) return false;
  const c = toolInput && toolInput.command;
  const cmd = Array.isArray(c) ? c.join(" ") : String(c ?? toolInput?.cmd ?? "");
  return new RegExp(h.editShellRe).test(cmd);
}

// 전 하네스의 툴 이름 합집합 — "어느 하네스에서 왔든 이건 편집 툴이다" 같은 **하네스 무관 판정**에 쓴다.
//  합집합이 안전한 이유: 하네스마다 이름 공간이 겹치지 않는다(claude 는 `apply_patch`·`edit` 를 내지 않고,
//  codex 는 `Edit`·`edit` 를 내지 않는다). 그래서 추가는 가산적이고 오탐을 만들지 않는다.
//  ⚠ 손으로 적은 집합을 쓰면 하네스를 추가할 때마다 이 집합이 스테일해져 그 하네스에서만 판정이 조용히 빠진다.
export function allToolNames(group) {
  const out = new Set();
  for (const id of HARNESS_IDS) for (const t of harness(id).tools[group] || []) out.add(t);
  return out;
}

// 이 툴 호출이 우리 MCP 서버 것인가 — 맞으면 **서버 접두어를 뗀 bare 이름**, 아니면 null.
//  하네스마다 접두어 형태가 다르다(`mcp__lively__whoami` vs `lively_whoami`) — 문자열을 코드에 박으면
//  한쪽 하네스에서 판정이 **항상 false** 가 되어 세션 상태·기록 인정이 통째로 무음이 된다(#1519 §4).
export function mcpToolName(id, server, full) {
  const prefix = harness(id).tools.mcp(server, "");
  const s = String(full || "");
  return s.startsWith(prefix) ? s.slice(prefix.length) : null;
}

// ── 기록 fork 인정 (#4217) ─────────────────────────────────────────────────
// 종료 게이트(stop-writeback-gate)는 «기록이 없으면 세션당 1회 막는다». 그런데 기록을 부모 대화를 물려받은 fork 에
//  백그라운드로 맡기면, fork 가 아직 쓰는 중에 메인이 턴을 끝내 게이트가 막고 → 메인이 같은 내용을 **중복 기록**한다
//  (#4201 실측 07:02:06Z). fork 의 쓰기는 부모 세션 id 로 훅에 오므로(실측) 플래그 공유는 문제가 아니고 **순서**가 문제다.
//  그래서 «기록 fork 가 떠 있다»를 게이트가 알아야 한다. 코딩용 fork 와 가르는 규약 = 사람이 붙이는 이름의 머리
//  `기록:` (전각 콜론·앞 공백 허용). 기록 묶음 스킬(#4218)이 이 머리를 붙인다.
export const RECORD_FORK_PREFIX = "기록:";
export function isRecordForkLabel(label) {
  return /^\s*기록\s*[:：]/.test(String(label ?? ""));
}
// codex v2 의 이름표(#6302) — v2 spawn_agent 는 과제(message)가 훅에도 암호문으로 와서(0.172.0 실측) 평문 이름은 task_name
//  ([a-z0-9_] 만 받는다)뿐이다. 세션 주입 가이드의 codex 고정 호출이 `record_<n>` 을 쓴다.
export const RECORD_FORK_TASK_PREFIX = "record_";
export function isRecordForkTaskName(name) {
  return /^record(?:_|$)/i.test(String(name ?? "").trim());
}
// codex 가 v2 full fork 로 부모의 툴 결과까지 물려주기 시작한 판(rust-v0.163.0 — preserve_fork_prefix 기본 true). 표의 codex
//  forkCarriesContext 주석 참조.
export const CODEX_FULL_FORK_MIN = [0, 163, 0];
export function versionAtLeast(v, min) {
  for (let i = 0; i < min.length; i++) {
    const a = Number(v?.[i] ?? 0), b = Number(min[i] ?? 0);
    if (a !== b) return a > b;
  }
  return true;
}

// 이 툴콜이 «기록 fork 를 백그라운드로 띄웠다»인가 — 맞으면 {agentId}(모르면 빈 문자열), 아니면 null.
//  동기 실행(끝난 뒤에야 PostToolUse)·이름 없는 fork·fork 축이 빈 하네스는 전부 null 이다.
export function recordForkLaunch(id, toolName, toolInput, toolResponse) {
  const h = harness(id);
  if (typeof h.forkLaunch !== "function" || !(h.tools.fork || []).includes(String(toolName || ""))) return null;
  const f = h.forkLaunch(toolInput || {}, toolResponse);
  if (!f || !f.async || !isRecordForkLabel(f.label)) return null;
  return { agentId: f.agentId || "" };
}

// SubagentStop 페이로드에서 끝난 자식의 id 들 — 표시 파일 이름으로 쓴 값 어느 것이든 하나면 이어진다(codex v2 는 스레드 id 와
//  agent_path 둘). 하네스가 모르면 빈 배열. readHead(path) → 파일 앞부분 문자열(fs 는 호출부가 넘긴다 — 런타임 의존 0 규율).
export function subagentIdsOf(id, payload, readHead = () => "") {
  const h = harness(id);
  if (typeof h.subagentId !== "function") return [];
  let v;
  try { v = h.subagentId(payload || {}, readHead); } catch { return []; }
  return (Array.isArray(v) ? v : [v]).map((x) => String(x ?? "")).filter(Boolean);
}
// 옛 이름(첫 id 하나) — 호환용.
export function subagentIdOf(id, payload) {
  return subagentIdsOf(id, payload)[0] || "";
}

// 이 하네스의 기록 fork 가 부모의 툴 결과까지 물려받나(#6302) — 표의 forkCarriesContext 축. 모르면(축 없음·예외) 거짓.
//  io = { readHead(path), readText(path), home } — fs·홈은 호출부가 넘긴다(런타임 의존 0 규율).
export function forkCarriesContext(id, payload, env = {}, io = {}) {
  if (!isKnownHarness(id)) return false;
  const h = HARNESS[id];
  if (typeof h.forkCarriesContext !== "function") return false;
  try { return !!h.forkCarriesContext(payload || {}, env || {}, io || {}); } catch { return false; }
}

// 이 하네스에서 기록 fork 를 띄울 수 있나(#4219) — fork 축이 빈 하네스(opencode·agy·grok)는 자식이 부모 대화를 못 받는다.
//  모르는 id 는 거짓이다(harness() 의 claude 폴백을 타면 모르는 하네스에 fork 를 권하게 된다).
export function canRecordFork(id) {
  return isKnownHarness(id) && (HARNESS[id].tools.fork || []).length > 0;
}

// 사람이 대화하지 않는 실행인가(#4219) — 표의 headless 축. 모르면(축 없음·판정 중 예외) 참 — 머리말 headless 축 주석.
//  readHead(path) → 파일 앞부분 문자열(없으면 던져도 된다). fs 는 호출부가 넘긴다(런타임 의존 0 규율).
export function isHeadlessRun(id, payload, env = {}, readHead = () => "") {
  const h = harness(id);
  if (typeof h.headless !== "function") return true;
  try { return !!h.headless(payload || {}, env || {}, readHead); } catch { return true; }
}

// 기록 fork 진행 중 표시 = **자식마다 파일 하나** `<sid>.writeback-pending.<자식 id>` (work-flag 가 세우고 걷고, 게이트가 읽는다).
//  한 파일에 줄 목록으로 두면 기록 fork 둘을 한 메시지에서 병렬로 띄울 때 두 훅 프로세스의 «읽고-고쳐-쓰기»가 겹쳐 한쪽
//  등록이 사라진다(리뷰 지적 — .blocked 를 O_EXCL 로 원자화한 것과 같은 부류). 파일 생성·삭제는 각각 호출 하나라 겹쳐도 안전하다.
//  자식 id 는 파일 이름에 안전한 글자만 남긴다(codex v2 task_name 은 `/root/x` 처럼 `/` 를 품는다 — 경로 조작 차단).
export const RECORD_PENDING_FLAG = "writeback-pending";
// 표시의 유효기간 — SubagentStop 이 영영 안 오는 경우(자식 비정상 종료)의 안전판. 기록 fork 는 실측 146초(#4201 §8), 본문 생성만
//  p90 90초·최대 400초라 20분이면 정상 fork 는 넉넉히 덮고, 죽은 표시가 넛지를 오래 막지 않는다. 종료 게이트·기록 넛지가 같이 쓴다.
export const RECORD_PENDING_TTL_MS = 20 * 60_000;
export const recordPendingPrefix = (sid) => `${sid}.${RECORD_PENDING_FLAG}.`;   // 끝의 점이 경계 — s1 이 s10 의 표시를 줍지 않는다
export function recordPendingFileName(sid, childId) {
  const safe = String(childId || "unknown").replace(/[^A-Za-z0-9._-]/g, (c) => `%${c.codePointAt(0).toString(16)}`).slice(0, 120);
  return recordPendingPrefix(sid) + safe;
}

// ── 세션 토큰 파일(#4135) — 이미 떠 있는 세션에 게이트웨이가 **나중에** 실어 준 세션 스코프 자격 ──────────────
//  env(LIVELY_TOKEN·LIVELY_MCP_TOKEN)는 판을 띄울 때 한 번만 실린다. 그 뒤 게이트웨이가 그 세션 앞으로 자격을 굽거나 바꿔도 살아 있는
//  프로세스의 env 는 못 바꾼다 — 그래서 **파일**이 하나 더 있다: `<HOME>/.lively/session-tokens/<세션id>.json` = { hook, mcp }.
//  노드 에이전트가 게이트웨이의 sessionTokens op 를 받아 쓴다(terminal/session-token-file.ts — 자리 규칙이 **같아야** 한다).
//  세션 id 는 그 판의 LIVELY_SESSION_ID 다. 훅은 매 호출 이 파일을 **먼저** 보고, 없으면 종전 순서(env → 공유 파일)로 떨어진다.
//  파일이 env 보다 앞인 이유: env 는 띄울 때의 스냅샷이고 파일은 게이트웨이가 그 뒤에 정한 정본이다(회수·재발급 포함).
//  사람이 연 셸(LIVELY_SESSION_ID 없음)엔 파일이 없다 — 종전과 글자 그대로 같다.
//  ⚠ 런타임 의존 0 규율 — fs 는 호출부가 넘긴다(readFile(path) → 문자열, 없으면 던진다).
const SESSION_ID_SAFE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export function sessionTokenFile(HOME, env = process.env) {
  const sid = String(env.LIVELY_SESSION_ID || "").trim();
  if (!HOME || !sid || !SESSION_ID_SAFE_RE.test(sid)) return null;
  return `${HOME}/.lively/session-tokens/${sid}.json`;
}
export function sessionTokenFromFile(kind, HOME, readFile, env = process.env) {
  const file = sessionTokenFile(HOME, env);
  if (!file) return "";
  let raw;
  try { raw = readFile(file); } catch { return ""; }
  try {
    const j = JSON.parse(String(raw || ""));
    const v = j && typeof j === "object" ? j[kind] : "";
    return typeof v === "string" ? v.trim() : "";
  } catch { return ""; }
}
