// 구성원 AI 계정 커넥터 끄기 (#4213 T6 #4427 · codex #6302) — 구성원 AI 계정 커넥터를 막은 워크스페이스에서 하네스에 실을 값 한 벌.
//  claude 는 env(claude.ai 커넥터), codex 는 argv(ChatGPT 앱)다. 두 자리가 같은 값을 쓴다: 판(pane)의 하네스(catalog.harnessSettingsArgv) ·
//  Claude와 Codex의 대화 런타임.
//  import 가 0 인 잎이다 — 대화 런타임이 이 값 하나 때문에 catalog 전체를 끌어오지 않게.
//
//  실측(2026-10-16 매니지드 lively-46e3, Claude Code 2.1.301): `--settings '{"env":{"ENABLE_CLAUDEAI_MCP_SERVERS":"false"}}'` 로 띄우면
//   init 의 mcp_servers 에서 claude.ai 커넥터만 빠지고 lively·lively-local·figma 는 그대로다. 같은 값을 env 로 준 `claude mcp list` 도 같았다.
//  ⚠ pane env(`-e`)로 싣지 않는다 — 셀프호스트 격리(sudo → box-spawn)는 env_reset 으로 sudoers 가 안 적은 이름을 지운다
//   (session-env-contract 머리말). `--settings` 는 argv 라 그 경계를 그대로 넘는다. 하네스 명령 앞에 `env` 를 붙이지도 않는다 —
//   런처가 «실행 파일 바로 뒤 이어 열기 인자 수» 를 세므로(resumeArgc, #4695) 자리가 밀린다.
export const CLAUDE_AI_CONNECTORS_OFF_ENV: Readonly<Record<string, string>> = Object.freeze({ ENABLE_CLAUDEAI_MCP_SERVERS: "false" });

// codex(ChatGPT 로그인)의 «ChatGPT 에 연결한 앱» 끄기 (#6302). 그 앱들은 codex 안에서 `codex_apps` MCP 서버 하나로 뜬다.
//  실측: `-c features.apps=false` 면 그 서버째 빠진다 — 2026-10-20~22 맥 · 매니지드 0.157.1 에서 mcpServerStatus 에 codex_apps 가 없고
//   모델이 앱 도구를 못 부른다(지식 chatgpt-apps-codex-measured-4930 §3) · 0.172.0 에서 app/installed 가 전부 enabled·callable false
//   (org/collect/chatgpt-apps.ts chatgptAppsAllOff 머리말) · 2026-12-15 맥 0.172.0 `codex -c features.apps=false features list` → apps false
//   (기본은 stable true). `-c` 는 `resume`·`fork` 서브커맨드 뒤에서도 받는다(같은 판 `codex resume --help`).
//  ⚠ config.toml 은 건드리지 않는다 — `features.apps` 는 표 안 키라 사용자의 `[features]` 와 부딪히고, 멤버 홈 파일을 정책에 맞춰
//   넣고 걷을 시점이 없다(설계 chatgpt-apps-codex-design-4930 §4).
//  ⚠ 최선 노력이다(claude 의 env 와 같다): 셸이 열린 판에서 `codex -c features.apps=true` 로 다시 띄우면 켜진다. 그 ChatGPT 워크스페이스가
//   관리 설정으로 앱을 켜도록 고정하면 `-c` 가 질 수 있다(같은 설계 §4 «-c 가 지는 경우»).
export const CODEX_APPS_FEATURE = "features.apps";
export const CODEX_APPS_OFF_ARGV: readonly string[] = Object.freeze(["-c", `${CODEX_APPS_FEATURE}=false`]);
