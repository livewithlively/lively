# 새 멤버 온보딩 가이드

> 단일 출처: `kit/setup/onboarding.ko.md` (발행 시 `/install` 번들에 포함 → 설치 시 멤버 머신으로).
> 멤버용 사용법은 [사용가이드](user-guide.ko.md), 훅 상세는 `lively/runbooks/hooks.ko.md`.

온보딩은 **세 층**입니다 — 섞어서 생각하면 빠뜨립니다.

| 층 | 언제 | 누가 | 어디서 |
|---|---|---|---|
| **① 조직 셋업** | 인스턴스당 1회 | 관리자 | 웹 **`#/onboarding`** — 5단계 진행률(회사·페르소나·업무규칙 / 카테고리 / 지식 / 구성원 / 제품 DB). 다 채우면 AI 세션의 셋업 안내가 **자동으로 사라집니다**. |
| **② 멤버 추가** | 멤버당 1회 | 관리자 | 아래 **§A** (~5분) |
| **③ 멤버 설치 + 내 환경 가져오기** | 멤버당 1회 | 멤버 본인 | [사용가이드](user-guide.ko.md) — 설치 1커맨드(~5분). 예전에 AI를 쓰던 사람이면 `온보딩 도와줘` 로 **기존 작업 메모리·스킬·연결 이관**(사용가이드 §3) |

**흔한 실수: ②③만 하고 ①을 잊는 것.** 그러면 멤버가 설치를 마쳐도 회사 맥락이 비어 있어 AI 가 baseline 안내만 합니다. ①의 진행상황은 웹 `#/onboarding` 에 있고 **AI 세션에도 같은 내용이 주입**되므로, 세션에서 "온보딩 어디까지 됐어?"라고 물어도 됩니다.

> **전달 방식(2026-06-12~):** 컨텍스트·리플렉스는 **user-level 훅**으로 전달됩니다. 한 번 setup 하면 멤버는 **어느 폴더에서 `claude` 를 켜든**(자기 코드 레포 포함) 회사 맥락+리플렉스를 받습니다 — 실행 디렉토리 무의미. (`/install` 번들을 푼 폴더는 설치 부트스트랩 아티팩트이지 "여기서만 켜야 하는 워크스페이스"가 아닙니다.)

---

## A. 관리자 절차 (멤버당 1회)

조직콘텐츠·멤버·신원은 모두 **게이트웨이 DB 가 단일 진실원천**이고 관리 웹 UI(`/ui`)에서 편집한다.
(구 `lively-org`(조직콘텐츠 git)·`context-setup`(발행물 git) 레포 + `build-context.mjs --publish` 발행 단계는 폐기됐다 — 2026-06-24. 콘텐츠는 위키 DB 에서 `/install` 이 동적 생성하고, 설치는 그 번들 한 경로로 단일화. 엔진 `workflow-std` + 게이트웨이 `lively` 만 유지.)

1. **멤버 추가** — 관리 UI `/ui` '구성원' 탭에서 멤버 생성. 채울 것(저장 시 person/person_identity 로 자동 동기화 → 비개발자 UI 편집이 즉시 신원 매칭에 반영):
   - 표시명 + **이메일** (필수 — Slack/Notion/ClickUp 교차소스 신원 조인 키)
   - 외부계정 연결: **Discord id**(봇 API 가 이메일을 안 주므로 수동 바인딩 필수), **ClickUp 이메일**(초대 주소와 동일해야 자동 조인)
   - **권한(scope)**: 전체 7종 `items·context·db·admin·runtime·memory·code`(단일출처 `lively/src/capabilities/scopes.ts`). 보통 멤버는 `items·context·db`.
2. **토큰 발급** — 같은 관리 UI '구성원/토큰' 탭에서 그 멤버 토큰 발급(회수 가능한 **DB 토큰**, revoke 즉시·재시작 불요).
   발급하면 **토큰이 박힌 `/install` 설치 명령 한 줄**(OS별)이 그대로 나온다 — 멤버에게 그것만 전달하면 된다.
   - ※ `admin`(데이터/정책)·`runtime`(커스텀 훅·AI 도구)은 **반드시 DB 토큰** — 정적 토큰(`.env` `AUTH_TOKENS_JSON`) 불가(회수 불가 토큰의 fleet 제어 차단 = kill-switch).
   - 부트스트랩/CI 등 예외에만 `.env` `AUTH_TOKENS_JSON` 정적 토큰(`openssl rand -hex 32`, 추가 시 게이트웨이 재시작). 채팅에 평문으로 남기지 말 것.
3. **ClickUp 멤버 초대** — 1번과 같은 이메일로. (Discord 는 봇이 이미 서버에 있어 추가 작업 없음.)
4. 토큰(또는 발급된 설치 명령)을 멤버에게 **안전한 채널로** 전달 (1Password/대면 등 — 메신저 평문 금지).

## A2. 오프보딩 (멤버 이탈·정리 — install 의 역연산)

멤버가 나가거나 머신을 정리할 때. **클라이언트 제거(멤버 머신) + 서버측 권한 회수(게이트웨이)** 두 쪽을 모두 해야 한다.
이건 **영구 제거**다 — 일시 비활성(incognito `LIVELY_OFF=1`, §D)과 다르다.

1. **클라이언트 제거(멤버 머신)** — 멤버가 [사용가이드 §8](user-guide.ko.md) 대로 `lively uninstall` 실행(Mac·Windows 동일).
   `~/.claude/settings.json` 의 lively 훅 + `claude mcp remove lively`, `~/.codex/config.toml` 의 lively-managed 블록,
   `~/.zshrc` 의 `LIVELY_TOKEN`·PATH export, `~/.lively/` 자산을 떼어낸다(tmux 등 사용자 설정은 보존, 백업 먼저).
   머신 회수라 멤버가 못 하면 관리자가 그 계정에서 실행하면 된다.
2. **서버측 권한 회수(게이트웨이 — 필수)** — 관리 UI `/ui` '구성원/토큰' 탭에서 **그 멤버 토큰을 회수(revoke)** — DB 토큰은 즉시 무효(재시작 불요). (정적 `.env` `AUTH_TOKENS_JSON` 토큰이었다면 그 항목 삭제 + 게이트웨이 재시작.)
   클라이언트 제거만으로는 토큰이 살아있어 그 토큰을 아는 사람이 계속 접속 가능하다. 서버에서 끊어야 진짜 차단된다.
3. **토큰 로테이션 트리거(보안)** — 유출 의심/공용 머신이었다면 그 멤버 토큰뿐 아니라 같은 채널로 노출됐을 수 있는
   토큰도 함께 로테이션(§E "토큰을 잃어버림/유출 의심" 절차). 최소한 이탈 멤버 토큰은 재발급하지 말고 **영구 폐기**.
4. (선택) 신원 정리 — 사람을 완전히 지우려면 `lively` 에서 해당 person/person_identity 비활성화.
   보통은 과거 작업 귀속(audit)을 위해 person 은 남기고 토큰만 회수한다.

> 제거 안전장치: uninstall 은 **lively-managed 영역(센티넬/식별 가능 훅)만** 떼고, 마커가 없으면 그 파일은 안 건드린다.
> `~/.lively` 는 기본 휴지통 이동(`~/.lively.removed-<타임스탬프>`)이라 되돌릴 수 있고, `--purge` 로 완전 삭제한다.
> 무엇이 지워질지 먼저 보려면 `--dry-run`.

## B. 멤버에게 전달

멤버 설치·사용·트러블슈팅 절차는 **[사용가이드](user-guide.ko.md)** 에 있습니다(토큰 박힌 `/install` 한 줄 명령 붙여넣기 — Mac/Windows 동일, 또는 setup 스크립트 실행). 멤버에게는 그 문서 + 2단계에서 발급한 토큰(또는 설치 명령)만 전달하면 됩니다.

관리자가 멤버에게 **미리 일러줄 것** 두 가지:
- 첫 `claude` 실행 시 **신뢰(trust) 프롬프트** 1회 승인 (훅 실행 동의 — 회사 배포라 안전).
- **세션 훅(시작 현황 주입·라이트백 게이트)은 Mac·Windows 모두** 동작(2026-06-17 정정 — 이전 "Windows 미지원"은 오정보).

## C. 플랫폼별 지원 범위 — **Mac/Windows 동일**

| | Mac | Windows |
|---|---|---|
| 팀 컨텍스트 자동 전달(user-level 훅 + 정적 파일) | ✅ | ✅ |
| MCP 게이트웨이 툴(스토어·도메인맵·ClickUp·DB·메모리) | ✅ | ✅ |
| **세션 훅**(시작 현황 주입·라이트백 게이트·자가 게이팅·커스텀 훅) | ✅ | ✅ |

**구 "Windows 훅 미지원"은 오정보였음(2026-06-17 정정).** Claude Code 는 Windows 에서 훅을 정상 실행하고
(공식 docs), 우리 설치기는 Windows 용으로 절대경로 forward-slash 커맨드를 생성해 셸 의존이 없다. 단
Windows 설치(`kit/cli/bootstrap.ps1` → `lively install`)가 `~/.lively` 를 `$env:USERPROFILE`(=Node `os.homedir()`) 기준으로 써야 훅이 읽는다(06-17 수정).
상세: `lively/runbooks/hooks.ko.md` §8.

## D. 전달 메커니즘 (user-level)

- **컨텍스트**: setup 이 `~/.lively/context.md`(정적 org-content) 를 깔고, SessionStart 훅(`session-preload`)이 매 세션 게이트웨이에서 최신본을 받아 주입(+ 로컬 write-back 캐시로 오프라인 폴백). 재설치 불요.
- **키트 자동 업데이트(#858)**: 훅 코드·배선(settings.json·config.toml)까지 **자동 갱신**된다. 게이트웨이가 설치 번들의 지문(`kit_version`)을 `runtime-config` 에 실어 서빙 → `session-preload` 가 로컬 `~/.lively/kit-version` 과 비교 → 다르면 `self-update.mjs` 를 **detached** 로 띄워 백그라운드 재설치(`/install` → 검증 → 번들 동봉 `user-install.mjs`). **적용은 다음 세션**(하네스가 훅·설정을 세션 시작에 스냅샷하므로) — 클로드 코드 오토업데이터와 같은 계약. 끄기: 관리탭 토글(`hooks.self_update`) / 개인 `LIVELY_NO_AUTO_UPDATE=1`.
  - 자동 전파 대상: 훅 러너 5종 + 배선(새 이벤트 포함) + auto-approve + work-roots + Codex MCP 서버 목록 + **lively CLI 자신**(#864 — 기존 멤버는 다음 세션에 `lively` 를 손 안 대고 획득한다).
  - **자동 안 되는 것 — 딱 하나**: Claude 쪽 MCP 클라이언트 등록(`claude mcp add`). `remove`→`add` 가 원자적이지 않아 백그라운드 실패 시 멤버 MCP 등록이 사라진다 → 그래서 자동 업데이터에서 일부러 뺐다.
    **이걸 `lively update`(#864)가 닫는다** — 포그라운드 CLI 는 사람이 보고 있고 실패를 즉시 알릴 수 있으니 안전하게 재등록할 수 있다.
    → **관리자가 org MCP 서버를 추가하면**: Codex 는 자동. Claude 는 멤버가 `lively update` 1회(종전엔 1,400자 설치 명령을 다시 복붙해야 했다).
- **자가 게이팅(work-roots)**: writeback 게이트는 'lively work' 세션에서만 작동 — **cwd 가 `~/.lively/work-roots`(줄당 절대경로 prefix; env `LIVELY_WORK_ROOTS` 로도 augment) 아래** OR **그 세션에서 lively MCP 툴 사용** 시. 개인 레포에선 게이트가 애초에 안 뜸. setup 이 조직 work-root(예: 워크스페이스 경로)를 1건 시드하며, 비면 기본은 "밖에선 침묵"(오설정이 누구도 귀찮게 하지 않음).
- **기록 범위(#5016)**: 위 자가 게이팅은 «기록 넛지» 한 가지만 거른다. 그와 별개로 조직(관리자)이 «작업 폴더에서만(기본 · 허용 목록) | 어디서나(제외 목록)» 를 정하고(관리 ▸ AI 능력 ▸ 스킬 · 훅 ▸ 기록 범위), 구성원은 컴퓨터마다 목록만 덮어쓴다. «어디서나» 면 제외 폴더 안에서 켠 세션만 꺼지고, «작업 폴더에서만» 이면 작업 폴더 밖에서 켠 세션은 **인코그니토와 같다**(훅은 게이트웨이를 건드리지 않고 종료 — 세션 시작 훅만 이 컴퓨터 설정을 받아 옴 · MCP 도구 0개). 작업 폴더 = 라이블리가 띄운 세션(웹·노드 · `lively run`) · `.lively/project.json` 아래 · 등록 폴더 아래(`lively work-root add [경로]` · 클로드 `/lively-connect` · 코덱스 `$lively-connect` · 웹 «내 컴퓨터별 연결», work-roots 파일 줄 포함). `lively scope` 로 이 컴퓨터의 유효 값을 보고, `lively work-root add|remove` 로 목록을 바꾼다(방식에 맞춰 작업 폴더·제외 폴더를 고른다). 범위 밖 세션 시작 때 사람에게 한 줄이 뜨고, 그 자리에서 등록하면 그 세션도 다음 지시부터 연결된다(그 세션 앞부분 대화도 함께 올라간다).
- **켜짐 알림 · 스위치**: 범위 안 세션도 시작 때 사람에게 «켜져 있습니다(on) · 바꾸려면 `/lively-mode off | readonly`»(코덱스 `$lively-mode`) 한 줄이 뜬다. 손잡이는 `/lively-mode` 하나이고 상태는 셋이다 — on(켜짐) · readonly(읽기전용: 회사 맥락과 읽는 도구만, 기록·대화 업로드·쓰는 도구는 멈춤) · off(꺼짐: 훅 멈춤 · 라이블리 도구 호출 차단 — 인코그니토와 같은 상태). 기본은 **이 세션만**이다 — 그 대화만 바뀌고 새 세션은 다시 켜진 채 시작한다. 이후 세션에도 끄려면 `/lively-mode off 기억`(`lively off --remember`) — 그 폴더와 그 아래 모든 폴더에 적용되고 이 컴퓨터에 남는다(readonly 는 기억시킬 수 없다). 다시 켜기는 `/lively-mode on`. 읽기전용·인코그니토로 **연** 세션은 세션 안에서 on 으로 못 바꾼다. `/lively-connect`·`/lively-disconnect` 는 별칭으로 남는다. 라이블리가 띄운 세션에는 알림이 뜨지 않는다.
- **실행 모드(#1007+)** — 이 세션이 라이블리와 얼마나 상호작용하나. per-session: `lively run --readonly` / `--incognito` 로 그 세션만, `lively mode <normal|readonly|incognito>` 로 디폴트 변경(웹 새-세션 폼엔 '라이블리 모드' 셀렉터). claude-code 만 동작(codex 는 정적 헤더 제약).
  - **일반(normal)**: 주입 ○ / 쓰기 ○ (기본).
  - **읽기전용(readonly, `LIVELY_MODE=readonly`)**: 주입 ○ / 쓰기 ✗ — 게이트웨이가 쓰기 MCP 툴을 tools/list 에서 소거하고 REST 쓰기를 403(**서버 강제**). 기밀·보안 작업 중 자동 writeback 이 조직 스토어에 새어드는 걸 막는다.
  - **인코그니토(incognito, `LIVELY_MODE=incognito` + `LIVELY_OFF=1`)**: 주입 ✗ / 읽기 ✗ / 쓰기 ✗ — 게이트웨이가 lively 툴을 **0개** 노출(빈 표면 = 사실상 연결없음) + 훅 4종(session-preload·work-flag·stop-writeback-gate·run-custom) off(클린룸). ⚠ 구 `LIVELY_OFF=1` **단독**은 훅만 off 였고 쓰기는 안 막혔다 — 이제 인코그니토가 서버측 전체차단을 함께 걸어 진짜 클린룸이 된다. 구 `LIVELY_HOOKS_OFF` 는 `LIVELY_OFF` 의 back-compat alias.
  - **단일 헤더(#1007+)**: 세 모드는 세션 env `LIVELY_MODE` → MCP 헤더 **`x-lively-mode`** 한 개로 게이트웨이에 전달된다(무상태 /mcp 라 요청마다 재계산 = per-session). 미래 모드를 더해도 새 헤더·재등록이 필요 없다. 전이기엔 구 `x-lively-readonly`/`x-lively-incognito` 헤더도 fallback 으로 인정하고 CLI 가 구 env 를 함께 세팅한다(미전파 설치 안전) — 전파 완료 후 정리 예정.

## E. 자주 묻는 것

| 증상 | 답 |
|---|---|
| 훅이 부담스럽다 / 개인작업 분리 | `LIVELY_OFF=1` 환경변수로 즉시 전체 비활성(클린룸, 재시작 불요). 구 `LIVELY_HOOKS_OFF` 도 동작(alias) |
| 토큰을 잃어버림/유출 의심 | 관리자가 UI '구성원/토큰' 탭에서 해당 토큰 회수(즉시) + 새 토큰 발급 → 전달, 멤버는 새 토큰으로 설치 재실행. (정적 토큰이면 `AUTH_TOKENS_JSON` 항목 교체 + 게이트웨이 재시작.) |
| 팀 컨텍스트가 옛날 것 같다 | 보통 매 세션 자동 갱신이라 그대로. 훅/설정 갱신이 필요하면 설치/업데이트 재실행(`/install` 최신 묶음) |
| 세션 시작 현황이 안 뜬다 | `~/.lively/token`·`~/.lively/context.md` 존재 확인 — 없으면 설치 재실행. 그래도 안 되면 게이트웨이(:8080) 상태 확인 |
| writeback 게이트가 개인 레포에서도 뜬다 | 그 세션에서 lively MCP 툴을 썼거나 cwd 가 등록 work-root 아래라 그렇다 — `LIVELY_OFF=1` 로 끄거나 work-roots 에서 해당 경로 제거 |
| MCP 연결 안 됨 | 멤버가 `lively doctor` — 무엇이 빠졌는지 + 해결 명령을 짚어 준다. 대개 `lively update` 로 해결 |
| 뭐가 문제인지 모르겠다 | 멤버에게 `lively doctor` 출력을 받아라 — 게이트웨이 도달·토큰 유효·훅·MCP·키트 버전을 한 화면에 보여준다 |
