# liv-connect-gitlab — 깃랩 연결

깃랩 이슈·MR 대화와 릴리스 노트를 라이블리 자료함으로 모은다. 깃랩은 앱 등록 없이 **각자의 개인 액세스 토큰**으로 연결한다.

## 길 고르기

`org_connect_status` 의 `gitlab` 줄을 본다. 깃랩의 길은 개인 토큰(`token`) 하나다 — 그 길의 `state` 마다:
- `connect` → «연결»부터 · `set_scope` → «모을 프로젝트»부터 · `collecting` → «확인»만 하고, 범위를 바꾸려면 말해 달라고 한 줄 알린다.
- `ask_admin` → 토큰은 넣었지만 이 사람은 수집을 켤 수 없다 — 관리자에게 «깃랩 수집 켜기»를 부탁하게 한다.
- `reconnect`(개인 토큰 길) → 저장한 토큰이 연결로 세지지 않는다. `token_check` 가 `rejected` 면 깃랩이 그 토큰을 거절한 것이니 `token_note` 를 전하고 새 토큰을 만들어 넣는다. `unchecked` 면 토큰은 그대로 두고 `me_credential_verify { kind:"gitlab_pat", scope_key:"<호스트>" }` 로 다시 확인한다. 둘 다 연결됐다고 말하지 않는다.
- 상태를 더 자세히 볼 때는 `org_gitlab_collect` 다(내 연결 `me_connected` · 켜짐 `enabled` · 누구 연결로 도는지 `member` · 범위 `scope` · 마지막 실행 `last_run`).

## 연결 — 개인 액세스 토큰

- gitlab.com 이면 이 토큰 하나로 자료 모으기와 AI 직접 사용(이슈 · MR · 파일 읽기)이 함께 된다. 회사 깃랩은 이 토큰으로 모으기만 된다.
- 깃랩 계정 로그인으로 받는 연결(`me_oauth_connect { server:"gitlab" }`)은 AI 가 깃랩을 직접 쓰는 용도라 **수집에는 쓸 수 없다**. 수집에는 이 토큰이 필요하다.
- 권한은 **read_api**, 코드까지 읽게 하려면 `read_repository` 도. 만료일은 넉넉하게 잡는다.
- 회사 깃랩이면 그 주소(호스트, 예: `gitlab.회사.com`)가 필요하다. 라이블리 계정 이메일의 도메인으로 짐작해 보고, 모를 때만 한 번 묻는다. gitlab.com 이면 그대로.

브라우저가 있으면 토큰은 당신이 만들어 저장한다(사람 몫은 로그인뿐):
1. `browser_navigate { url:"https://<호스트>/-/user_settings/personal_access_tokens?name=Lively&scopes=read_api" }`(코드도 읽으면 `scopes=read_api,read_repository`). 옛 깃랩이면 `/-/profile/personal_access_tokens`. 로그인 화면이면 로그인만 `browser_handoff` 로 넘긴다.
2. 이름 · 권한이 채워진 것을 보고 만료일을 정한 뒤 [Create token]을 누른다. 토큰이 나오면 읽지 말고 곧바로 `browser_capture_secret { target:"gitlab_pat" }` — 그 탭의 호스트가 칸의 호스트가 된다.
3. 아래 4로 확인하고 `browser_navigate { url:"about:blank" }`.

브라우저가 없으면:
1. 사람에게: «깃랩에서 프로필 ▸ Preferences ▸ Access Tokens 로 가서 새 토큰을 만들어 주세요. 권한은 **read_api** 를 꼭 체크해 주세요.»
2. 토큰 넣기 — 라이블리 [가져오기] 화면의 깃랩 칸에 넣게 안내한다(공통 «지키는 것» 6 — 주소는 `whoami` 의 `org.gateway_url` 뒤에 `/ui/#/connect/gitlab`). 사람이 대화에 붙이겠다고 하면 그 경고를 먼저 하고: `me_credential_set { kind:"gitlab_pat", scope_key:"<호스트, 예: gitlab.com>", secret:"glpat-…", meta:{ auth_header:"PRIVATE-TOKEN", token_prefix:"" } }`. 호스트를 빼면 gitlab.com 으로 간주돼 회사 깃랩에서는 실패한다.

4. `me_credential_verify { kind:"gitlab_pat", scope_key:"<호스트>" }` 로 실제로 통하는지 확인한다. `token:"rejected"` 면 돌아온 말을 그대로 전하고 새 토큰을 만든다(브라우저가 있으면 당신이). `ok:null` 이면 아직 확인하지 못한 것이다 — 토큰이 틀렸다고 말하지 않고 한 번 더 확인한다. 통하면 `org_gitlab_collect` 의 `me_connected` 가 true 다.

## 모을 프로젝트

- 프로젝트 목록: `org_collect_scope_options { system:"gitlab" }`.
- ⚠ **범위를 비우면 이 계정이 구성원인 프로젝트 전부(비공개 포함)를 모은다.** 모은 자료는 워크스페이스 구성원 모두에게 보인다(공개범위 규칙을 따로 정하지 않았다면). 비우기 전에 말하고 확인받는다.
- 첫 연결에서는 먼저 `org_gitlab_collect` 로 확인한다. `collector_id` 가 있으면 꺼 둔 상태와 범위를 그대로 두고, 사람이 변경을 요청했을 때만 바꾼다. 새로 켤 때는 아래 입력에 `only_if_new:true` 를 함께 보내고, `kept:true` 면 기존 설정을 유지했다고 알린다.
- 켜기: `org_gitlab_collect_set { enabled:true, scope:{ projects:"group/project group/project2", include_mrs:"on", include_releases:"on", backfill_since:"YYYY-MM-DD" } }` — 범위는 꼭 `scope` 안에. 깃랩 주소(호스트)는 토큰을 넣을 때 정한 값을 따른다.
  - 수집기는 사람마다 하나다 — 바꾸는 것은 이 사람의 범위뿐이다.

## 확인

- 켜면 첫 수집이 바로 시작된다. 기다리지 말고 곧바로 한 번만 `org_gitlab_collect` 의 `last_run` 을 본다. 들어온 자료: `source_list { system:"gitlab", limit:5 }`.
- 켤 때 «이슈 대화 정리 규칙»(증류 업무 `issue-threads`)이 함께 준비된다 — 처음이면 **켜진 채로** 만들어진다. 이미 있던 규칙은 그대로 둔다(꺼져 있으면 사람에게 확인받고 `org_distill_duty_upsert { key:"issue-threads", enabled:true }`).

## 함정

- 회사 내부망에만 있는 깃랩에는 라이블리 클라우드가 닿지 못한다. 그런 깃랩은 회사 안에 직접 설치한 라이블리에서만 모을 수 있다.
