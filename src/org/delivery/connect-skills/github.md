# liv-connect-github — 깃허브 연결

깃허브 이슈·PR 대화와 릴리스 노트를 라이블리 자료함으로 모은다.

## 길 고르기

`org_connect_status` 의 `github` 줄을 본다. 깃허브는 구성원 토큰으로 연결하는 길이 둘이지만(`app` 라이블리 앱 = GitHub App · `token` 개인 토큰) **`routes` 에는 이 사람이 쓸 길 하나만 온다** — 그 길로 한다. 다른 길을 선택지로 꺼내지 않는다. 배포 방식은 묻지 않는다 — 길의 상태가 이미 그것을 반영한다.
- 어느 길이 오나: 이미 쓰는 길(모으는 중 · 연결됨) → 워크스페이스가 정한 길(`route_choice.pref`) → 지금 시작할 수 있는 앞선 길(GitHub App 이 준비됐으면 App · 준비 전이면 앱을 등록할 수 있는 사람에게는 앱 등록(`register`), 아니면 개인 토큰).
- 길마다 절: `app` → 아래 «라이블리 앱(GitHub App)» · `token` → 아래 «개인 토큰».
- 관리자(`route_choice.can_set`)가 워크스페이스의 길을 바꾸고 싶어 하면 `org_connect_route_set { app:"github", route:"app"|"token"|"auto" }`. 바꿔도 이미 다른 길로 모으고 있는 사람의 연결은 그대로다. 구성원에게는 이 설정을 꺼내지 않는다.
- `reconnect`(개인 토큰 길) → 저장한 토큰이 연결로 세지지 않는다. `token_check` 가 `rejected` 면 깃허브가 그 토큰을 거절한 것이니 `token_note` 를 전하고 새 토큰을 만들어 넣는다. `unchecked` 면 토큰은 그대로 두고 `me_credential_verify { kind:"github_pat" }` 로 다시 확인한다. 둘 다 연결됐다고 말하지 않는다.
- 상태를 더 자세히 볼 때는 `org_github_collect`(내 연결 `me_connected` · 켜짐 `enabled` · 누구 연결로 도는지 `member` · 범위 `scope` · 마지막 실행 `last_run`)와 `org_github_connect_status`(앱 준비 `app_ready`)다.

## 라이블리 앱(GitHub App)

라이블리 앱 길의 `state` 마다:
- `collecting` → «확인»만 하고, 범위를 바꾸려면 말해 달라고 한 줄 알린다.
- `set_scope` → «모을 저장소»부터.
- `connect` → «연결»부터.
- `register` → «앱 등록»부터(이 사람이 등록할 수 있다). 사람이 지금 앱을 만들고 싶어 하지 않으면 — `route_choice.can_set` 이 true 일 때만 `org_connect_route_set { app:"github", route:"token" }` 로 워크스페이스의 길을 개인 토큰으로 정하고 «개인 토큰» 절로 간다. false 면 이 사람은 길을 바꿀 수 없다: «관리자가 [가져오기] ▸ 깃허브 ▸ ‹연결 방식 정하기›에서 개인 토큰으로 바꾸면 토큰으로 연결할 수 있어요.» 한 줄을 주고 끝낸다. 등록을 끝내면 «연결»로 이어 간다.
- `ask_admin` → 앱이 아직 없으면(`app_ready=false`) 관리자에게 보낼 한 줄을 준다: «라이블리 [가져오기] ▸ 깃허브에서 ‹앱 등록›을 하면 돼요.» 앱이 있는데 `ask_admin` 이면 이 사람은 수집을 켤 수 없다 — 관리자에게 «깃허브 수집 켜기»를 부탁하게 한다. (개인 토큰을 쓸 수 있는 사람에게는 이 상태 대신 개인 토큰 길이 온다.)
- `preparing` → 사람이 할 일은 없다 — «라이블리가 GitHub App 을 준비하고 있어요.» (개인 토큰을 쓸 수 있는 사람에게는 이 상태 대신 개인 토큰 길이 온다.)

{{registration}}

### 연결 — 읽힐 저장소를 고르는 것이 곧 범위

1. `org_github_connect {}`를 호출한다. 브라우저가 있으면 `authorization_url`을 직접 연다. 없으면 그 링크를 주고 말한다. «깃허브에서 계정을 승인하고 가져올 개인 계정이나 조직을 골라 주세요.» 링크는 10분 동안 유효하다. 409면 앱 등록 상태를 다시 확인한다.
2. 매니지드는 먼저 깃허브 계정 사용 승인을 받는다. 이미 설치한 계정이 있으면 «어느 계정의 저장소를 가져올까요?» 화면에서 개인 계정이나 조직을 고른다. **로그인한 계정과 가져올 조직은 다를 수 있다.** 사용자가 지정하지 않았다면 설치가 하나여도 직접 고르게 한다. 민감한 인증 단계는 사람에게 넘긴다.
3. 설치가 없거나 [다른 계정이나 조직에 설치]를 골랐다면 깃허브에서 설치 대상과 저장소를 확인받고 설치한다. 조직 관리자 승인이 필요하면 기다린다. 기존 설치 설정 화면이 나오면 삭제하거나 개인 토큰으로 바꾸지 않는다.
4. `org_github_connect_status`의 `connected`와 `org_github_collect`의 `me_connected`를 확인한다. 로그인이나 앱 설치만으로 연결 완료라고 말하지 않는다.

## 개인 토큰

개인 토큰 길의 `state` 마다:
- `collecting` → «확인»만 하고, 범위를 바꾸려면 말해 달라고 한 줄 알린다.
- `set_scope` → «모을 저장소»부터.
- `connect` → 아래 «개인 토큰으로 연결»부터.

### 개인 토큰으로 연결

GitHub App 이 없거나 사람이 원할 때. 저장소를 고르는 화면이 없어서, 토큰이 볼 수 있는 저장소 전부가 대상이 된다는 점을 먼저 말한다.
- 브라우저가 있으면 토큰은 당신이 만들어 저장한다(사람 몫은 로그인뿐): `browser_navigate { url:"https://github.com/settings/tokens/new?scopes=repo&description=Lively" }` → 로그인 · «Confirm access» 화면이면 그것만 `browser_handoff` 로 넘긴다 → 만료를 정하고 [Generate token] → 토큰이 나오면 읽지 말고 곧바로 `browser_capture_secret { target:"github_pat" }` → `browser_navigate { url:"about:blank" }` → 아래 3.
- 브라우저가 없으면:
1. 사람에게: «깃허브 ▸ Settings ▸ Developer settings ▸ Personal access tokens 에서 토큰을 만들어 주세요.» classic 토큰이면 `repo` 권한이 필요하다.
2. 토큰 넣기 — 라이블리 [가져오기] 화면의 깃허브 칸에 넣게 안내한다(공통 «지키는 것» 6 — 주소는 `whoami` 의 `org.gateway_url` 뒤에 `/ui/#/connect/github`). 사람이 대화에 붙이겠다고 하면 그 경고를 먼저 하고: `me_credential_set { kind:"github_pat", scope_key:"", secret:"<토큰>", meta:{ auth_header:"Authorization", token_prefix:"Bearer " } }`. `scope_key` 는 비워 둔다(호스트 이름을 넣으면 수집은 되지만 AI 도구가 토큰을 못 찾는다). 앱 연결과 개인 토큰은 같은 자리를 쓴다 — 나중에 앱으로 연결하면 토큰이 그 연결로 바뀐다.
3. `me_credential_verify { kind:"github_pat" }` 로 실제로 통하는지 확인한다. `token:"rejected"` 면 돌아온 말을 그대로 전하고 새 토큰을 만든다. `ok:null` 이면 아직 확인하지 못한 것이다 — 토큰이 틀렸다고 말하지 않고 한 번 더 확인한다. 통하면 `org_github_collect` 의 `me_connected` 가 true 다.

## 모을 저장소

- 저장소 목록: `org_collect_scope_options { system:"github" }`.
- ⚠ **범위를 비우면 선택한 설치에서 내가 볼 수 있는 저장소 전부(비공개 포함)를 모은다. 개인 토큰은 해당 토큰이 볼 수 있는 전체가 대상이다.** 모은 자료는 워크스페이스 구성원 모두에게 보인다(공개범위 규칙을 따로 정하지 않았다면). 비우기 전에 이 사실을 말하고 확인받는다.
- 저장소마다 모을지 당신이 고르고, PR 리뷰 대화·릴리스 노트도 함께 모을지(기본 둘 다 켬), 언제부터 읽을지(비우면 전부)도 정한다.
- 첫 연결에서는 먼저 `org_github_collect` 로 확인한다. `collector_id` 가 있으면 꺼 둔 상태와 범위를 그대로 두고, 사람이 변경을 요청했을 때만 바꾼다. 새로 켤 때는 아래 입력에 `only_if_new:true` 를 함께 보내고, `kept:true` 면 기존 설정을 유지했다고 알린다.
- 켜기: `org_github_collect_set { enabled:true, scope:{ repos:"owner/repo owner/repo2", include_prs:"on", include_releases:"on", backfill_since:"YYYY-MM-DD" } }` — 범위는 꼭 `scope` 안에. 정하지 않은 항목은 빼고 보낸다.
  - 수집기는 사람마다 하나다 — 바꾸는 것은 이 사람의 범위뿐이다.
- 앱을 설치할 때 고르지 않은 저장소는 범위에 적어도 읽히지 않는다(조용히 건너뛴다). 더 읽게 하려면 깃허브 ▸ Settings ▸ Applications 에서 그 앱의 저장소 선택을 넓힌다 — 브라우저가 있으면 당신이 그 화면을 열어 고른 저장소를 더하고 [Save]를 누른다(사람에게는 어느 저장소를 더할지 확인만 받는다).

## 확인

- 켜면 첫 수집이 바로 시작된다. 기다리지 말고 곧바로 한 번만 `org_github_collect` 의 `last_run` 을 본다. 들어온 자료: `source_list { system:"github", limit:5 }`.
- 켤 때 «이슈 대화 정리 규칙»(증류 업무 `issue-threads`)이 함께 준비된다 — 처음이면 **켜진 채로** 만들어져 이슈·PR 대화가 지식으로 정리된다. 이미 있던 규칙은 그대로 둔다(꺼져 있으면 사람에게 확인받고 `org_distill_duty_upsert { key:"issue-threads", enabled:true }` 로 켠다 — 리니어·깃랩과 같이 쓰는 규칙이다).

## 함정

- github.com 만 지원한다. 회사 자체 깃허브 서버(GitHub Enterprise Server)는 연결되지 않는다.
- 설치가 하나도 없으면 «볼 수 있는 저장소가 하나도 없습니다»로 실패한다 — «연결»을 다시 한다.
