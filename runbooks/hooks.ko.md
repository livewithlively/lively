# 훅 패키지 런북 — 세션 훅 4종 + 커스텀 훅 런너 (Phase C ④) + 도메인 authoring (⑤) 운영 노트
*[English](hooks.md)*

원칙: **트리거는 결정적으로, 판단은 인-컨텍스트로.** 훅은 LLM/모델 API 를 절대 호출하지 않는다 —
텍스트를 주입하거나 플래그를 만질 뿐이고, 판단은 작업 맥락이 살아있는 세션이 한다.

소스(단일 출처): `kit/hooks/` (제품 레포 — 세션 훅 4종: session-preload·sync-harness-assets·work-flag·stop-writeback-gate + **run-custom**(커스텀 훅 런너) + `settings-hooks.json` 템플릿 + `test-hooks.sh`).
멤버 홈에 까는 파일 목록의 단일 출처는 `kit/setup/kit-manifest.mjs` 의 `HOOK_SCRIPTS`(self-update·usage-report·하네스 어댑터·공유 모듈 포함).
배포(멤버 설치): 게이트웨이 `/install` 번들의 `kit/setup/user-install.mjs` 가 `~/.lively/hooks/` 로 복사하고, 사용자
`~/.claude/settings.json`(`CLAUDE_CONFIG_DIR` 가 있으면 그 안)에 hooks 블록을 비파괴 머지한다(`userLevelHooksBlock`·`runnerHooksBlock`·`safeMergeUserSettings`).
파일 기반 경로: `kit/generator/build-context.mjs` 가 `--publish <out-dir>` 와 `--install-hooks <dir>…`(독푸드)
경로에서 `<target>/.claude/hooks/*.mjs` + `<target>/.claude/settings.json`(hooks 블록 비파괴 머지)을 에밋한다.

## 1. 훅 계약 (공식 문서 검증 완료 — ground truth)

| 훅 | 이벤트/매처 | stdin | stdout/exit |
|---|---|---|---|
| `session-preload.mjs` | SessionStart, matcher `startup\|resume\|clear` (compact 는 재주입 노이즈로 의도적 제외) | 읽지 않음(hang 차단) | 성공 시 한국어 현황 블록 + exit 0 → 세션 컨텍스트로 주입. 실패는 전부 무출력 exit 0 |
| `sync-harness-assets.mjs` | SessionStart, matcher `startup\|resume\|clear` | 읽지 않음 | 조직 하네스 자산(스킬·서브에이전트·커맨드)을 게이트웨이에서 받아 하네스 디스크에 비파괴 materialize. 바뀐 게 있으면(claude) `{"hookSpecificOutput":{"hookEventName":"SessionStart","reloadSkills":true}}`, 그 외 무출력. 항상 exit 0(fetch 실패 시 디스크 현상 유지) |
| `work-flag.mjs` | PostToolUse ×3 (`mcp__lively__.*`, `Edit\|Write\|MultiEdit\|NotebookEdit\|Bash`, `Agent\|Task` — #4217) + **SessionStart**(`startup\|resume\|clear`) + **SessionEnd** — #1059 · **UserPromptSubmit + Notification(matcher 없음) + Stop** — #1221 · **SubagentStop** — #4217 · **StopFailure** — #4821 | hook-input JSON (session_id, tool_name, hook_event_name, reason, notification_type/message …) | 출력 없음, 항상 exit 0. PostToolUse=플래그 touch(기록 fork 를 띄우면 `.writeback-pending` 표시). SubagentStop=그 표시 걷음. SessionStart=claude UUID 매핑 보고(정밀복원). SessionEnd(reason=prompt_input_exit\|logout)=정상종료 보고(복원목록 '종료됨'). **UserPromptSubmit/PostToolUse/Notification/Stop=세션 실행 단계 보고**(아래 §1.6) |
| `stop-writeback-gate.mjs` | Stop (matcher 없음) | hook-input JSON (`stop_hook_active` 포함) | 차단 시에만 `{"decision":"block","reason":…}` + exit 0 (동일 라이브 세션 재가동). 그 외 무출력 exit 0 |

> **memory_write 는 work-flag 에서 의도적 제외** — work-flag.mjs `WRITE_TOOLS_DEFAULT`·settings-hooks 매처에 **넣지 않는다**.
> no-op 스텁이라 플래그하면 '이미 기록함'(.writeback) 오판을 만든다(실구현 시 두 곳에 동시 추가). `memory_*` MCP 툴은
> 2026-06-24 폐기돼 현 표면에 없다(`knowledge_*` 로 통합) — 기본 목록에 남아 있던 `memory_save` 도 2026-09-30 뺐다(#4501). 기록 인정 목록은
> 관리탭 런타임 설정 `write_tools`(`~/.lively/hooks-config.json` 미러)로 재배포 없이 바꾼다.

매처의 MCP 서버명은 **클라이언트 등록 라벨 `lively`** (`register-clients.sh` 의 MCP_LABEL) —
서버 self-name 'context-ontology' 가 아니다.

### 게이트 결정표 (stop-writeback-gate — 결정적, 세션당 정확히 1회)
1. `LIVELY_OFF=1` · 읽기전용 세션(`LIVELY_MODE=readonly`) · 관리탭 비활성(`hooks.stop_writeback_gate=false`) → 통과
2. `stop_hook_active === true` → 통과 (필수 루프가드; 하드 8블록 캡과 별개의 이중 가드)
3. lively work 세션이 아님(cwd 가 등록 work-root 밖이고 `<sid>.lively` 도 없음) → 통과 (자가 게이팅 — 개인/타 레포 너지 금지)
4. `<sid>.writeback` 존재 (이미 기록함) → 통과
5. `<sid>.worked` 부재 (의미있는 작업 없음) → 통과
6. `<sid>.blocked` 존재 (이미 1회 너지) → 통과
7. 기록 fork 진행 중(#4217 — Stop 의 `background_tasks` 에 `기록:` 서브에이전트, 필드가 없으면 20분 안의
   `<sid>.writeback-pending.*`) → 통과(`.blocked` 안 씀 — fork 가 기록 없이 끝나면 다음 Stop 에서 너지)
8. 그 외(worked 만 있음) → `.blocked` 원자 생성(O_EXCL) + decision:block — 사유는 `writeback_notice`(관리탭 커스텀
   또는 서버 기본값, `hooks-config.json` 미러). 없으면 activity_log·knowledge_save(외부 원문은 source_save)로 기록하거나
   그대로 재종료하라는 스텁

## 1.5 커스텀 훅 런너 (run-custom.mjs — 2026-06-16)
- 웹 관리(**runtime** scope)에서 정의하는 커스텀 훅(`org_hook`)을 실행하는 **불변 런너**. 본문(source_code)은 멤버 디스크에 저장하지 않는다 — 매 세션 게이트웨이 `GET /api/ui/org/runner/hooks?harness=&event=`(멤버 토큰 인증, `src/capabilities/delivery/hooks.ts` 의 `org_runner_hooks`)에서 enabled 훅을 받아 임시파일로 실행 후 삭제.
- 이벤트당 고정 엔트리 1개로 settings 에 박힌다(SessionStart·**SessionEnd**·UserPromptSubmit·PreToolUse·PostToolUse·Stop·SubagentStop·Notification·PreCompact·PostCompact — `user-install.mjs runnerHooksBlock`). 커스텀 훅 추가/삭제는 settings 재작성 불요 — 동적성은 전부 서버측.
  - **⚠ SessionEnd 만 명시 `timeout: 10`(#1043)**: Claude Code 는 종료 경로 SessionEnd 훅에 `timeout` 미선언 시 **floor 1500ms** 만 준다(`getSessionEndHookTimeoutMs`: env `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS` 없으면 `max(1500, 설정훅 timeout*1000)`, ceiling 60s). run-custom 이 SessionEnd 에서 게이트웨이 fetch(org 훅 조회)를 하다 원격 게이트웨이면 1500ms 를 넘겨 `AbortSignal` 로 잘리고 `SessionEnd hook … failed: Hook cancelled` 워닝이 떴다. 명시 timeout 이 그 상한을 올린다(run-custom 은 자체 상한으로 실제로는 대개 <200ms 종료 — 종료가 느려지지 않는다). ⚠ 이 값을 settings 에 반영하려면 `safeMergeUserSettings` 가 **전문(entry) 비교로 회수**해야 한다(command 문자열만 보면 timeout 변경이 기존 설치에 안 박힌다 — user-install.test ⑨).
- **게이트웨이 미도달 시 캐시 폴백 + grace 노브(#1008)**: 최근 성공 캐시로 실행한다. 유효기간은 `runtime_config.hook_grace_ms`(관리탭 ▸ 커스텀 훅 ▸ "오프라인 캐시 유효기간" · session-preload 가 매 세션 `~/.lively/hooks-config.json` 로 미러 · run-custom `graceMs()` 가 읽음) — **기본 `null`=무제한**(마지막 접속 기준 영구 실행: 게이트웨이 없이도 동작하는 로컬-자족 훅 — 스킬 라우터·spec-blind 품질게이트 — 이 오프라인에서 유지된다). 양수(ms) 설정 시 그 경과 후 fail-CLOSED(회수창), `0`=즉시 중단. `content_hash` 필수+일치만 실행하고(캐시에도 동일 적용) 재접속 시 캐시가 통째 교체되므로, enabled=false/제거는 재접속한 다음 세션부터 무효(실효 kill-switch) — 무제한이어도 변조·미회수 위험은 없다. `timeout_sec` 마다 SIGKILL(no-block 불변식). `LIVELY_OFF=1` 최상단 종료. (종전엔 10분 하드코딩이라 오프라인 10분 후 위 로컬-자족 훅까지 죽었다 — #1008 에서 관리탭 노브로 승격.)
- **비용 — 실행 방식·목록 재사용·시간 예산(#5034)**: 러너는 프롬프트마다·툴 호출마다 돈다. 2 vCPU gVisor 세션 노드가 포화하자 프롬프트 제출 러너가 평시 3~5초 → 26~32초로 늘어 하네스 상한 30초에 통째로 취소됐다(그때까지 모은 AGENTS.md·관련 지식 주입도 함께 버려짐).
  - **제품 시드 훅은 기본으로 러너 안의 워커 스레드에서 돈다** — 훅마다 node 프로세스를 새로 띄우지 않는다(맥미니 실측 훅 하나 CPU 50~64ms → 14~20ms). 부트스트랩이 stdin 을 «입력 한 덩어리 뒤 끝나는 스트림» 으로 바꾸고 `process.argv` 를 `[node, 훅 파일]` 로 맞추고 eval 스레드가 전역에 두는 `require`·`module` 등을 지운 뒤 훅을 import 한다 — exit·exitCode·잡히지 않은 오류·출력 상한·타임아웃이 프로세스 때와 같다. **직접 만든 훅은 기본으로 종전처럼 프로세스**다 — 본문에 `lively-hook-runtime: worker` 를 넣거나 이 머신이 `LIVELY_HOOK_RUNTIME=worker` 면 스레드로 간다. ⚠ 스레드는 네이티브 호출(FIFO·멈춘 네트워크 파일시스템의 동기 읽기 등)에 묶이면 끊을 수 없고 러너가 끝날 때 그 스레드를 기다린다 — 그래서 우리가 시험하는 시드 훅만 기본으로 넣는다(외부 명령·느린 디스크를 기다리는 직접 만든 훅엔 표식을 넣지 않는다).
  - **스레드로 같게 못 도는 훅은 소스를 보고 프로세스로 보낸다**(`runtimeOf`, 시드여도·표식이 있어도): `child_process` 사용(스레드의 자식은 러너 fd 를 물려받아 하네스가 그 자식을 기다린다 · 동기 자식 실행은 러너 종료까지 붙잡는다) · fd 0~2 를 숫자로 쓰는 호출·경로(`writeSync(1,…)`·`writeFileSync(1,…)`·`/dev/stdout`·`/proc/self/fd/1` — 스레드는 러너 stdout 을 같이 써서 출력이 수집·병합·전파 정책을 건너뛴다) · `chdir`·`umask(값)`·`setuid` 계열·`process.kill(process.pid)` · `require.main === module` 관용구. 주석 **줄**만 빼고 보므로(줄 안의 주석·문자열·정규식은 그대로) 틀리면 느려질 뿐이다. 변수로 넘긴 fd 같은 것은 정적 검사로 못 잡는다 — 직접 만든 훅이 기본 프로세스인 또 하나의 이유다.
  - **되돌리기 세 단계**: 조직 `runtime_config.hooks.runtime = "process"`(관리탭 ▸ 커스텀 훅 ▸ «훅 실행 방식») · 이 머신만 `LIVELY_HOOK_RUNTIME=process` · 훅 하나만 본문에 `lively-hook-runtime: process` 주석. 러너 응답의 `runtime` 칸으로 전달되고 세션별 목록 재사용 캐시에도 함께 실린다(없으면 기본).
  - **제품 시드 훅끼리는 조직 설정 없이도 같은 sort 를 겹쳐 돈다** — 러너 응답의 `seed` 칸(시드 훅이면 true). 받은 순서에서 «이어진 시드 훅 중 sort 가 같은 것» 만 묶으므로 직접 만든 훅과의 앞뒤는 종전 그대로다. `concurrent`(관리탭 «직접 만든 훅도 같은 sort 끼리 동시에») 는 직접 만든 훅까지 넓힌다.
  - **차례가 필요 없는 훅(#6793)**: 본문에 `lively-hook-order: free` 를 밝힌 훅은 러너가 뜨자마자 돌고(앞 묶음을 기다리지 않는다) 뒤 묶음도 그 훅을 기다리지 않는다. 출력 이어붙이기·결정 병합의 자리는 종전 그대로(받은 순서)다. 예산은 첫 묶음과 같은 자격(혼자 예산을 다 쓰면 그 훅 탓 «timeout»)이다. 시드 중에는 지식 소환 네 판(knowledge-recall·-deliver·-stop·-compact)과 session-apps-inject 만 단다(`seed-content.test` 가 목록을 고정한다). 앞 훅이 적어 둔 것을 읽거나 같은 파일을 만지는 훅(자료 동기화·프로젝트 붙이기·이름짓기 안내)에는 달지 않는다. 왜: 2026-12-23 격리 실행 세션 실측 — 지시 한 번 7.8초 중 지식 소환 2.7초(sort 10)가 자료 받기(5)·올리기(20)와 차례로 더해졌다.
  - **훅 목록 재사용**: 같은 세션이 `LIVELY_HOOK_LIST_TTL_MS`(기본 60초) 안에 다시 부르면 게이트웨이에 묻지 않는다(`~/.lively/hook-list-cache/<이벤트>-<열쇠>.json`, 열쇠 = 게이트웨이·워크스페이스·하네스·신원·세션). 관리자의 끄기·고치기는 그 시간 안에 반영된다. `hook_grace_ms` 가 더 짧으면 그쪽을 따른다. 0 이면 매번 묻는다.
  - **시간 예산**: UserPromptSubmit·SessionStart 는 **하네스가 러너를 끊는 상한보다 앞서** 끝낸다 — 예산 = 상한 − 여유(5초, 상한이 짧으면 그 1/3). 상한은 `harness-registry` 의 `runnerCapMs`: claude UserPromptSubmit 30초(실측)·SessionStart 60초(하네스 기본) · codex 15초·10초(`CODEX_RUNNER_EVENTS`) · opencode·antigravity·grok·cursor 15초(어댑터가 SIGKILL). 상한보다 짧게 잡으면 원래 돌던 훅(SessionStart 의 `project-pull` 은 timeout_sec 120)을 일찍 자르므로 상한에 맞춘다. 훅을 띄우는 순간 남은 시간을 재서 모자라면 띄우지 않고(«budget»), 도는 훅의 상한·`LIVELY_HOOK_TIMEOUT_MS` 도 남은 시간으로 준다. «budget» 은 훅 탓이 아니라서 게이트웨이(health)에 보고하지 않는다(stderr 진단 줄에만). PreToolUse 에는 예산이 없다(막는 훅을 건너뛰지 않는다). `LIVELY_HOOK_EVENT_BUDGET_MS` 로 이 머신만 바꾼다(0 = 끔).
- **stdout 전파(이벤트별)**: `SessionStart`·`UserPromptSubmit` 는 raw 텍스트, `PostToolUse` 는 `additionalContext` JSON 으로 컨텍스트 주입. **`PreToolUse` 는 '결정'을 전파한다(#892)** — 텍스트가 아니라 `permissionDecision` 이라 이어붙일 수 없어, 러너가 훅들의 JSON 을 파싱해 **가장 제한적인 결정**으로 병합한다(`deny`>`defer`>`ask`>`allow`, `additionalContext` 는 전부 보존). 러너는 하네스에 훅 1개로 보이므로 이 병합을 러너가 직접 해야 한다. **`Stop` 은 '막기'만 전파한다**(2026-12-06, 시드 훅 `file-link-guard` · 2026-12-08, `project-push` 가 답에 적은 파일이 끝내 서버에 없을 때) — 러너가 조직 훅들의 `{"decision":"block","reason":…}` 를 모아 사연을 빈 줄로 잇고 막기 하나로 낸다. 이미 Stop 훅으로 이어 간 턴(`stop_hook_active`)이면 전파하지 않는다(턴이 안 끝나는 되돌이 금지). 그 외 이벤트(SessionEnd 등)는 부수효과만.
  - **컨텍스트 이벤트의 봉투**: 훅이 컨텍스트를 raw 텍스트로 내든 `hookSpecificOutput.additionalContext` 봉투로 내든 된다 — 러너가 합치기 전에 봉투를 벗긴다. 안 벗기면 훅 2개 이상일 때 stdout 이 `{...}\n\n{...}` 가 되어 하네스가 "JSON 같은데 파싱 실패" 로 **출력 전체를 버린다**(훅은 다 성공했는데 컨텍스트가 통째로 사라지는 무음 실패). 단 봉투에 `decision`·`systemMessage` 등 컨텍스트 외의 뜻이 함께 실려 있으면 벗기지 않고 그대로 내보낸다. ⚠ 그게 하네스까지 살아 가는 건 **raw 경로(claude 의 SessionStart·UserPromptSubmit)뿐**이다 — `PostToolUse`·codex 는 어차피 봉투로 재래핑되므로 결정을 실을 수 없고, 훅이 여럿이면 raw 경로에서도 다른 컨텍스트와 합쳐져 뜻을 잃는다. **컨텍스트와 결정을 한 봉투에 섞지 말 것.**
  - **전파 정책**: 관리탭 `runtime_config.hook_relay_decisions`(기본 `deny`·`ask`·`defer`). **`allow` 는 기본 제외** — 구성원의 권한 프롬프트를 건너뛰므로 명시 opt-in. 러너는 `/api/ui/org/runner/hooks` 응답의 `relay_decisions` 로 받는다(왕복 추가 없음).
  - **모듈 타입**: 훅 소스가 CJS(`require`)면 `.cjs`, ESM 이면 `.mjs` 로 실행한다. **CJS 소스를 `.mjs` 로 쓰면 `require is not defined` 로 첫 줄에서 즉사**하는데, 그게 #892 에서 spec-blind guard/tracker 가 등록 이래 내내 죽어 있던 원인이다.
- **실행 순서·동시 실행(#1470)**: 러너는 받은 순서(서버 정렬 `sort`·`id`)대로 돈다. 직접 만든 훅은 기본으로 **하나씩**이고, 제품 시드 훅끼리는 이어진 같은 `sort` 를 설정 없이 겹친다(#5034, 위 «비용»). 관리탭 ▸ 커스텀 훅 ▸ "같은 순서(sort)의 훅 동시 실행"(`runtime_config.hooks.concurrent`, 기본 꺼짐)을 켜면 `sort` 가 같은 훅끼리 한 묶음으로 **동시에**, 묶음 사이는 `sort` 오름차순으로 차례로 돈다(한 묶음 동시 실행 상한 8). 게이트웨이가 러너 응답에 `concurrent`·훅별 `sort` 를 싣고 캐시에도 함께 저장한다. 받은 훅 중 하나라도 `sort` 가 없으면(구 게이트웨이·구 캐시) 켜져 있어도 전부 하나씩 돈다. 출력 이어붙이기·PreToolUse 결정 병합은 끝난 순서가 아니라 `sort`·받은 순서로 고정이다. 한 훅의 timeout·크래시·러너 쪽 예외는 그 훅의 실패로만 남고 이웃 훅은 끝까지 돈다. ⚠ 직접 만든 훅은 기본 `sort` 0 이라 켜는 순간 제품 기본 훅(sort 0 묶음)과 겹친다 — 같은 파일을 쓰거나 다른 훅이 끝난 뒤에 돌아야 하는 훅은 켜기 전에 `sort` 를 나눈다. 시드 중 앞뒤가 있는 짝(project-pull-turn 5 · project-push-tool 20 등)은 `seed-content.test` PAIRS 가 sort 를 엄격히 다르게 유지한다.
- **훅 건강(#892)**: 훅이 죽거나 타임아웃되면 러너가 stderr 에 `[lively] hook '<id>' <사유>: <에러 헤드라인>` 을 남기고(디버그 로그), `POST /api/ui/org/runner/hook-report` 로 게이트웨이에 보고한다 → `org_hook.health`(멤버별 마지막 실패) → 관리탭 훅 목록에 `⚠ 실패 N대` 배지. **실패했을 때만** 보고하므로 정상 조직은 트래픽 0. 종전엔 크래시를 통째로 삼켜(`catch → ""`) '죽음'과 '결정 없음'이 구분되지 않았고, 그래서 죽은 훅을 아무도 몰랐다.
- 설계/검증: `research/2026-06-16-hook-tool-crud-구현.md`(내부 설계 노트 — 이 레포에 없음).

## 1.6 세션 실행 단계 보고 (work-flag — #1221, 화면 스크래핑 대체)

세션 카드의 **작업 중 · 확인 필요 · 대기 중**은 게이트웨이가 tmux 화면을 훔쳐보던 휴리스틱이었다(pane 제목의
브라유 스피너 `U+2801~28FF` · `capture-pane` 하단 승인 패턴). 그래서 ① Claude Code UI 가 바뀌면 조용히 깨지고
(#853 오탐 이력) ② 5분 폴링이라 tick 사이 변화를 놓치고 ③ 스피너를 안 그리는 코덱스는 **영영 '작업 중'이 안 됐다.**
#1059 가 '활동 시각'을 훅으로 옮긴 그 경로(`POST …/active`)에 **단계 자체**를 실어 보낸다.

| 이벤트 | 보고 | 비고 |
|---|---|---|
| `UserPromptSubmit` | `busy` | 턴 시작 |
| `PostToolUse` | `busy` | 턴 진행(긴 턴의 신선도 유지 겸함 — 종전 활동 보고 자리) |
| `Notification` (`permission_prompt`·`elicitation_dialog`·`agent_needs_input`) | `waiting` | **matcher 를 안 건다** — 타입 matcher 를 모르는 구 빌드에서 엔트리가 통째로 안 걸려 조용히 죽는 걸 피한다. 분류는 훅이 페이로드로(신형 `notification_type` / 구형 `message` 문구 둘 다) |
| `Notification` (`idle_prompt`) | `idle` | |
| `Stop` | `idle` | 턴 종료 |
| `StopFailure` | `idle` | API 오류(사용 한도·없는 모델 …)로 끝난 턴의 종료 — Claude Code 는 그때 Stop 대신 이것만 띄운다. 없으면 턴 시작의 `busy` 만 남는다(#4821) |
| `PermissionRequest` | `waiting` (코덱스 자동 검토 턴은 `busy`) | **코덱스 패리티** — 코덱스엔 Notification 이 없다. 코덱스는 이 훅을 부른 **뒤에** 답할 쪽을 고른다: 대화 기록의 마지막 `turn_context` 가 `approvals_reviewer=auto_review` + `on-request`·`granular` 면 검토 에이전트가 답하므로 사람을 부르지 않는다(#6014 — 그 전엔 승인 요청마다 «확인을 기다려요» 가 갔다). 못 읽으면 `waiting`. 검토가 드물게 사람에게 넘기면 busy 보고가 만료(10분)된 뒤 화면 판정이 잡는다 |
| `SessionStart`·그 외 알림(`auth_success` 등) | 보고 안 함 | 세션이 뜬 것은 작업이 아니다(활동 시각을 부풀리면 회수·'작업 완료' 판정이 함께 망가진다) |

- **전이는 항상 보낸다. 같은 상태의 반복만 60초 스로틀** — 플래그 `<boxId>.state`(내용=마지막 보고 상태). 전이가
  스로틀에 막히면 끝난 세션이 계속 '작업 중'으로 남고 회수도 영구 보호된다.
- 게이트웨이는 `@box_state`(tmux 세션 옵션, `"<phase> <epoch초>"`)에 새긴다 — 재기동 생존 + 목록 조회가 어차피
  읽는 `LIST_FMT` 한 줄에 딸려 와 조회 비용 0. **phase 와 시각을 한 문자열에 묶은 건 원자성** 때문이다(따로 쓰면
  두 write 사이에 조회가 끼어 '옛 상태 + 새 시각'이 나온다).
- #4588 — **idle 보고(Stop · `idle_prompt` 알림)엔 `bg`**(이 대화가 띄우고 아직 안 끝난 백그라운드 작업 수 — Bash 백그라운드·시간 초과로
  넘어간 Bash·백그라운드 에이전트·Monitor 의 띄움 − 완료 알림·TaskStop)를 함께 싣는다(`kit/hooks/bg-jobs.mjs`, 대화 기록 증분 읽기).
  **셸 작업은 출력 파일(`tasks/<id>.output`)을 쥔 프로세스가 있을 때만 센다**(리눅스 `/proc/<pid>/fd` · macOS `lsof` — 못 재거나 파일이 없으면 센다).
  완료 알림 없이 남은 대기 반복문이 점을 며칠씩 깜빡이게 하지 않으려고(2026-10-07 사람 요청 «실제로 도는지 체크해서 센다»).
  게이트웨이는 `"idle <epoch초> bg=<n>"` 으로 새기고(옛 파서는 앞 두 토큰만 읽는다). bg 없는 idle 에 직전 bg 를 **잇지 않는다**(못 센 훅이 옛 0 을 물려받으면 안 된다).
  목록은 마지막 보고가 idle·`bg=0` 이면 화면의 «… · 1 shell still running»(#4502 background)을 사이드바 점에 싣지 않는다 — 화면 숫자가
  AI 가 기다리는 작업과 어긋나 끝난 세션이 몇 시간씩 «작업 중» 으로 깜빡였다. 못 세면 bg 를 안 싣고 종전대로 화면을 믿는다.
- #5964 — **«작업을 마쳤어요» 알림은 정말 끝났을 때만** 나간다. 게이트웨이(`src/terminal/turn-done-notify.ts`)가 저장된 단계와 따로 «알림 축» 을 쥔다:
  idle 인데 `bg>0` 이거나 앞으로 올 `wake` 가 있으면 아직 일하는 중(작업 완료 알림이 AI 를 다시 깨운다 — 30분 넘게 그대로면 끝으로 민다).
  끝(busy→idle)은 6초 가라앉힌 뒤 민다. 같은 Stop 에서 다른 훅이 턴을 막으면(기록 게이트 · 조직 Stop 훅 — `decision:block`) 그 훅이
  `{"state":"busy","hold":true}` 를 보내고(`kit/hooks/stop-hold.mjs`) 게이트웨이는 그 idle 을 버린다(앞에 오든 뒤에 오든). 이어 간 턴의 끝(Stop ·
  `stop_hook_active`)은 work-flag 가 스로틀 없이 다시 보낸다. 미는 사건의 모양은 종전 그대로라 이미 깔린 데스크톱 앱이 따라온다.
  «이어 간다» 는 알림 판정에만 쓴다 — 저장된 단계·bg·예약은 건드리지 않는다. ⚠ `bg` 는 Claude Code 대화 기록으로만 센다 — 코덱스 등은 `bg` 가
  없어(모름) 백그라운드 작업이 남은 턴 끝도 종전대로 끝으로 민다.
- #4695 — 같은 idle 보고에 **예약 깨움**도 싣는다: `wake=<epoch초>`(다음 ScheduleWakeup — 가장 나중 결과의 `toolUseResult.scheduledFor`, `stop:true` 깨움이
  지운다 · 0 = 없음 또는 이미 지남) · `cron=<n>`(7일 안에 만든 열린 CronCreate 예약 수 — CronDelete · 한 번짜리 예약의 발화가 닫는다).
  `"idle <epoch초> bg=<n> wake=<epoch초> cron=<n>"` 으로 새긴다 — bg 는 세 번째 토큰 자리를 지켜 옛 파서는 그대로다. **둘은 함께 오거나 안 온다**:
  결과를 못 알아본 예약 호출이 남았거나 깨움 시각을 못 구했으면 «모른다» 라 훅이 둘 다 안 싣는다. 하네스 종료 규칙(`src/sessions/session-stop-rule.ts`)은
  이 둘 없이는 claude 세션을 «완료» 로 보지 않는다 — 옛 훅·못 알아본 결과는 세션을 살려 둘 뿐 끄지 않는다.
- **판정 우선순위**(`src/terminal/phase.ts resolveAgentPhase` — `terminal-sessions.ts` 가 재수출, 표는 `terminal-sessions.test.ts` 가 고정):
  신선한 `waiting` 보고 → 신선한 `busy` 보고 → 스피너(레거시) → capture-pane 대기(레거시) → `idle`.
  스피너가 보고된 `idle` 보다 위인 건 **Stop 게이트가 block 해 턴이 이어진 경우**를 구제하기 위해서다.
- **TTL 10분**(`PHASE_TTL_SEC`). 훅은 데몬이 아니라 **이벤트가 나야 실행된다** — 도구 하나가 10분 도는 동안엔
  갱신이 없다. 그래서 TTL 은 넉넉하고, 만료돼도 손실이 없다(레거시 폴백이 종전과 똑같이 답한다).
  미래로 찍힌 보고는 만료로 본다 — 노드 훅은 멤버 PC 시계라 스큐가 있으면 '영원히 신선한' 보고가 굳는다.
- **스크래핑은 아직 안 지웠다**(폴백). 보고가 없는 세션이 남기 때문이다: 구 세션 · `LIVELY_OFF=1`(incognito) ·
  훅 미배선 하네스. 보고 경로가 실증되면 `resolveAgentPhase` 의 3·4번 규칙을 지우는 것으로 은퇴시킨다.
  그 전에도 **신선한 보고가 있는 세션은 `capture-pane` 을 아예 건너뛴다**(우선순위상 결과를 못 바꾸므로).
- **노드 세션(#869)**: 노드엔 DB 가 없어 중앙 desired-state 레코드가 없다 → `/active` 가 404 였다. 게이트웨이가
  소유자 확인 후 노드 RPC `markActive` 로 릴레이한다(구 노드는 caps 미선언 → 안 보냄 = 종전 스크래핑 그대로).
- **회수 보호**: `SessionInfo.working`(접속 무관 '돌고 있다')에 **형제로 `awaiting`**(접속 무관 '승인 대기')을 더했다.
  탭이 없으면 `agentState` 가 waiting 을 offline 으로 덮어, **탭 닫아 둔 채 승인 다이얼로그가 떠 있는 세션이
  회수 대상**이었다(사람이 내리려던 결정을 잃는다). 두 값 모두 보고·스크래핑의 **합집합** — 회수는 되돌릴 수 없어
  과보호가 옳은 실패 방향이다.

## 2. 플래그 생명주기
- 디렉토리: `os.tmpdir()/lively-hooks/` (전 플랫폼 동일; macOS 는 유저별 0700 `$TMPDIR`=/var/folders/…/T),
  mkdir mode 0700. **공유 /tmp 미사용** — 공유 디렉토리 심링크 사전심기/플래그 스푸핑 표면 제거(적대 리뷰 반영).
- 파일: `<session_id>.worked` · `<session_id>.writeback` · `<session_id>.blocked` · `<session_id>.lively`(lively MCP 툴
  사용 — 자가 게이팅 신호) · `<session_id>.writeback-pending.<자식 id>`(기록 fork 진행 표시, #4217) (빈 파일).
  **box 단위 플래그**(세션 id 가 아니라 `LIVELY_SESSION_ID`): `<boxId>.<sid>.mapped`(+`.try` 쿨다운, 정밀복원 #1059) ·
  `<boxId>.state`(마지막 보고 단계 — 전이 판정·60초 스로틀, #1221). box 단위인 건 의도다 — `/clear` 로 claude sid 가
  바뀌어도 **같은 tmux 세션**의 상태는 이어져야 한다.
- session_id 는 `/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/` 화이트리스트 — 불일치 시 no-op(경로조작 차단).
- OS 템프는 재부팅 시 소멸 — 별도 GC 불요. `/clear` 는 새 session_id → 플래그 자연 리셋.

## 3. 토큰/주소 컨벤션 (시크릿 — 값 출력/커밋 절대 금지)
- 토큰·주소의 우선순위는 **그 창을 누가 띄웠나**로 갈린다(#959 — 정본 주석은 `kit/hooks/session-preload.mjs`):
  - 사람이 연 셸(`LIVELY_SESSION_ID` 없음): 플러그인 설정(`CLAUDE_PLUGIN_OPTION_TOKEN`) → `~/.lively/token`(0600) → env
    `LIVELY_TOKEN`. env 는 설치기가 rc 에 심은 파일의 스냅샷이라 재로그인 뒤엔 옛 값이다(#916·#2617).
  - 라이블리가 띄운 창(`LIVELY_SESSION_ID` 있음): env `LIVELY_TOKEN` → 플러그인 설정 → `~/.lively/token`. 거기 env 는 띄운
    쪽이 그 세션 몫으로 실은 값이다(공유 홈 박스의 세션 훅 토큰 #1719 · 위탁 판의 게이트웨이 주소 #4012 T5).
  - 세션 토큰 파일(#4135 — 게이트웨이가 떠 있는 세션 앞으로 나중에 실어 준 자격)이 있으면 토큰은 그것이 최우선이다
    (`harness-registry.mjs` 의 `sessionTokenFromFile`).
  - `self-update` 는 예외로 어디서든 파일 먼저(이 머신의 키트 설치를 다룬다). 모두 없으면 preload 는 조용히 무동작.
  **플래그·게이트는 무토큰 동작** — stop-gate 는 게이트웨이 비접촉이고, work-flag 는 라이블리가 띄운 box 세션
  (`LIVELY_SESSION_ID=box-*`)에서만 토큰으로 보고(UUID 매핑·정상종료·실행 단계 §1.6)하며 토큰이 없으면 그 보고만 건너뛴다.
- 게이트웨이 주소: 위와 같은 규칙으로 `~/.lively/gateway-url` ↔ env `LIVELY_GATEWAY_URL`(↔ 플러그인
  `CLAUDE_PLUGIN_OPTION_GATEWAY_URL`) → 모두 없으면 `http://localhost:8080`.
- 토큰 발급: 멤버 설치(`curl <gw>/cli | sh` → `lively` CLI 디바이스 코드 로그인)가 `~/.lively/token`(0600)에 직접
  기록한다. 관리자는 `org_token_mint`(회수 가능한 DB 토큰)로 발급할 수 있다. `.env` 의 정적 `AUTH_TOKENS_JSON` 은
  회수 불가라 사람용으로 비권장이다. **값을 stdout 에 출력하지 말 것**.

## 4. 선행조건
- `lively install`(CLI — `curl <gw>/cli | sh` 가 실행) 또는 박스의 `register-clients.sh` 로 `lively` MCP 등록(독푸드 하드 선행조건). **미등록이면 `mcp__lively__*` 매처가
  영영 안 맞아 `.writeback` 플래그가 서지 않는다** → 파일 작업을 한 모든 세션이 종료 시 1회 stop 너지를
  받는다(설계상 안전하나 노이즈). SessionStart preload(REST)와 Edit/Write 플래그는 등록 없이도 동작.
- preload 가 부르는 `GET /api/ui/org/preview`·`GET /api/ui/org/runtime-config` 는 scope 없이 인증만 요구한다 — 토큰에 특정 scope 가 필요 없다.

## 5. 비활성화 / 트러블슈팅
- 전역 끄기: `LIVELY_OFF=1`(구 `LIVELY_HOOKS_OFF` alias) — 모든 훅 스크립트(런너 포함) 공통으로 즉시 exit 0.
- 훅별 끄기: 관리탭 런타임 설정 `hooks.<이름>=false`(`~/.lively/hooks-config.json` 미러 — 예: `session_preload`·
  `work_flag`·`stop_writeback_gate`·`sync_harness_assets`·`self_update`).
- 영구 제거: 사용자 `~/.claude/settings.json`(키트 설치 기본 — `--install-hooks` 경로면 프로젝트 `.claude/settings.json`)
  의 hooks 블록에서 해당 entry 삭제(다른 키는 보존). 키트 통째 제거는 `kit/setup/user-uninstall.mjs`.
- 모든 스크립트는 페일오픈: 에러/타임아웃 → exit 0 무출력. 훅이 실제 작업을 막는 일은 구조적으로 없다.
- 유닛테스트: `bash kit/hooks/test-hooks.sh` (라이브 케이스는 `LIVE=1`).
- **플래그 전역 무동작 케이스**: `os.tmpdir()/lively-hooks` 경로가 일반 파일 등으로 선점되면 mkdir 가
  실패하고(페일오픈이라 차단은 없음) 모든 세션의 플래그/stop 너지가 조용히 꺼진다 — per-user tmp 라
  본인 외엔 만들 수 없으므로 자기충돌 한정(설계상 수용). 너지가 안 보이면 해당 경로가 디렉토리인지 확인.

## 6. 과금 그레이존 (§10.4 플래그)
Stop-block 의 재가동은 **동일 인터랙티브 세션의 연속**(구독 사용량)으로 동작하지만, 공식 문서가 과금
처리를 명시하지 않는다. 이상 징후(사용량 급증 등) 시 `LIVELY_OFF=1` 로 즉시 차단 가능.
게이트는 세션당 1회 + stop_hook_active 가드 + 하드 8블록 캡으로 루프 비용이 구조적으로 캡된다.

## 7. 스냅샷/trust 주의
- settings 는 **세션 시작 시 스냅샷** — 훅 배포는 다음 세션부터 적용된다. 배포 직후 기존 세션으로
  검증하면 거짓 음성. 신규 훅 첫 인지 시 trust 확인 프롬프트가 뜰 수 있다(정상).

## 8. Windows 훅 — **지원됨** (구 "미지원" 캐비앗은 오정보, 2026-06-17 정정)
Claude Code 는 **Windows 에서 훅을 정상 실행**한다(공식 docs: Windows 비지원 캐비앗 없음; SessionStart stdout
주입도 Mac 동일). 우리 설치기(`user-install.mjs`)는 Windows 용으로 **절대경로 forward-slash** 커맨드
(`node "C:/Users/<user>/.lively/hooks/…"`)를 생성 — POSIX 셸 변수 의존이 없어 Git Bash/PowerShell/cmd 어디서
실행돼도 동작한다(구 `$CLAUDE_PROJECT_DIR` 인용 가정은 더는 안 씀). **유일 주의: `~/.lively` 경로 일치** —
`kit/cli/bootstrap.ps1`(`irm <gw>/cli.ps1 | iex`)이 `$env:USERPROFILE`(=Node `os.homedir()`)에 써야 훅이 token/context.md 를 읽는다
(PowerShell `$HOME` 은 도메인/로밍/OneDrive 계정서 갈림 — 06-17 ps1 수정). 끄려면 `LIVELY_OFF=1`.

## 9. 도메인 authoring (⑤) 운영 노트
> **⚠ 폐기(2026-06-24)** — `propose_domain`·`domain_deprecate`(과 `dm_domain_edit` 등 도메인 authoring)는 제거됐고
> `category_create`·`category_update`·`category_edge_set` 이 단일 표면이다(`src/capabilities/domainmap-curation.ts` 은퇴 주석).
> 아래는 기록용이다.

- MCP 표면 24툴 — `propose_domain`(evidence 필수, status='proposed' 생성, 보호 리포 lively 403)과
  `domain_deprecate`(state active↔deprecated, merged 는 400) 추가. MCP 경유 쓰기는 `x-actor-type: agent`
  로 전달되어 domainmap change_log 에 actor_type='agent' 로 영속된다.
- **domain_deprecate 도 agent 한정 보호 리포 가드** — `setDomainState` 가 actor.type==='agent' 이면
  SYNC_BLOCKED_REPOS(기본 lively) 도메인의 lifecycle 변경을 403 으로 거부한다(스토어 단일 가드 관례 —
  proposeDomain 과 동일 원칙). human(웹) 경로는 무제한(기존 거동).
- **origin 은 실제 행위자 타입을 따른다** — propose 시 origin=actor.type(MCP 경유=agent, 웹/REST 인간
  경유=human). 어느 경로든 status='proposed' 로 생성되어 사람 confirm 을 기다리는 것은 동일(의도된 거동).
- **agent 는 confirmed 도메인을 편집할 수 없다(403)** — agent PATCH 는 proposed 행만, status 유지.
  human(웹) 경로는 기존 auto-confirm 거동 그대로. ※ CLI `domain-set --actor-type=agent` 로 confirmed
  행을 편집하던 패턴은 이제 403 — 의도된 행위 변경.
- propose 의 evidence 는 **change_log note 로만 영속**(`propose (evidence): …`) — UI 노출은 history 경유.
- deprecated 도메인은 모든 목록에 기본 노출(state<>'merged' 만 필터; bestDomainByTarget 도 미제외 —
  기존 매핑 유효 유지). 뱃지/필터링은 후속(DESIGN-GUIDE §0.5 절제 원칙).

## 10. known gaps
- **e2e-sandbox 리포 영구 잔존** — domainmap 에 repo-delete 가 없다. /ui 리포 셀렉터에는 자연스럽게
  표시된다(graceful). 정리하려면 DB 수술이 필요 — 보류. → **해소**: 이제 `repo_delete`(MCP·REST
  `POST /api/ui/domainmap/repo/delete`)로 정리할 수 있다.
- `~/.lively/token` 은 신규 컨벤션 — setup 스크립트(setup-mac.sh)가 아직 기록하지 않는다. 멤버 머신에선
  preload 만 조용히 무동작(정상). 후속: setup-mac.sh 에 기록 단계 추가 검토. → **해소**: 키트 설치의 `lively` CLI
  로그인(디바이스 코드)이 `~/.lively/token`(0600)을 기록한다(`setup-mac.sh` 는 더 이상 없다).
