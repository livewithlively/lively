# liv-connect-clickup — 클릭업 연결

클릭업의 작업·댓글·시간 기록을 라이블리로 가져온다. 클릭업은 자료함이 아니라 **프로젝트 탭**으로 들어온다(작업 = 프로젝트, 리스트·댓글은 그 아래). 앱 등록 없이 **각자의 API 토큰**으로 연결한다.

## 길 고르기

`org_connect_status` 의 `clickup` 줄을 본다. 클릭업의 길은 개인 토큰(`token`) 하나다 — 그 길의 `state` 마다:
- `connect` → «연결»부터 · `set_scope` → «가져올 리스트»부터 · `collecting` → «확인»만 하고, 범위를 바꾸려면 말해 달라고 한 줄 알린다.
- `ask_admin` → 토큰은 넣었지만 이 사람은 수집을 켤 수 없다 — 관리자에게 «클릭업 수집 켜기»를 부탁하게 한다.
- `reconnect`(개인 토큰 길) → 저장한 토큰이 연결로 세지지 않는다. `token_check` 가 `rejected` 면 클릭업이 그 토큰을 거절한 것이니 `token_note` 를 전하고 새 토큰을 만들어 넣는다. `unchecked` 면 토큰은 그대로 두고 `me_credential_verify { kind:"clickup_token" }` 로 다시 확인한다. 둘 다 연결됐다고 말하지 않는다.
- 상태를 더 자세히 볼 때는 `org_clickup_collect` 다(내 연결 `me_connected` · 켜짐 `enabled` · 누구 연결로 도는지 `member` · 범위 `scope` · 마지막 실행 `last_run`).

## 연결 — API 토큰

브라우저가 있으면 토큰은 당신이 만들어 저장한다(사람 몫은 로그인뿐):
1. `browser_navigate { url:"https://app.clickup.com/settings/apps" }`. 로그인 화면이면 로그인만 `browser_handoff` 로 넘긴다.
2. API Token 의 [Create token]을 `browser_read { query:"Create token" }` 로 찾아 누른다(2026-12-28 실측). 이름은 Lively, 만료는 Never 로 한다. 이미 있는 토큰은 가려져 보여(`pk_…`) 가져올 수 없으니 새로 만든다. 예전 토큰은 그대로 쓸 수 있고 지우지 않는다.
   - 만들 때마다 클릭업이 다시 로그인하라고 한다. 이미 로그인돼 있어도 나오는 본인 확인이니 `browser_handoff` 로 한 번 넘긴다: «클릭업이 토큰을 만들기 전에 비밀번호를 한 번 더 확인해요. 입력한 뒤 [완료]를 눌러 주세요.»
   - 토큰이 나오면 읽지 말고 곧바로 `browser_capture_secret { target:"clickup_token" }`. 토큰은 만든 직후 한 번만 보인다.
   - 예전 화면이라 [Create token]이 없으면 [Generate]를 누른다. [Regenerate]는 누르지 않는다(예전 토큰이 바로 못 쓰게 된다).
3. 아래 4로 확인하고 `browser_navigate { url:"about:blank" }`.

브라우저가 없으면:
1. 사람에게: «클릭업에 로그인한 뒤 왼쪽 아래 프로필 ▸ Settings ▸ Apps 로 가서 API Token 의 [Create token]을 누르고, 만료를 Never 로 해서 만들어 주세요. 비밀번호를 한 번 더 물을 수 있어요.» 토큰은 `pk_` 로 시작하고 만든 직후 한 번만 보인다. 예전 화면에 [Regenerate]만 있으면, 누르는 순간 예전 토큰을 못 쓰게 된다는 것도 말한다.
2. 토큰 넣기 — 라이블리 [가져오기] 화면의 클릭업 칸에 넣게 안내한다(공통 «지키는 것» 6 — 주소는 `whoami` 의 `org.gateway_url` 뒤에 `/ui/#/connect/clickup`). 사람이 대화에 붙이겠다고 하면 그 경고를 먼저 하고: `me_credential_set { kind:"clickup_token", scope_key:"", secret:"pk_…", meta:{ token_prefix:"" } }`. `scope_key` 는 반드시 비워 둔다 — 다른 값이면 수집이 토큰을 못 찾는다.

4. `me_credential_verify { kind:"clickup_token" }` 로 실제로 통하는지 확인한다. 실패하면 돌아온 사유를 그대로 전한다.

## 가져올 리스트

- 리스트 목록: `org_collect_scope_options { system:"clickup" }`.
- 가져온 작업은 이 워크스페이스 구성원 모두에게 보인다. 클릭업에서 비공개로 잠근 작업도 연결한 사람이 볼 수 있으면 함께 들어온다(클릭업이 주는 작업 정보에는 비공개 표시가 없다). 켜기 전에 이 사실을 말하고, 연봉이나 인사처럼 남이 보면 안 되는 리스트는 `exclude_list_ids` 로 뺀다.
- 비우면 **첫 번째 클릭업 워크스페이스의 모든 리스트**를 가져온다. 토큰이 여러 워크스페이스에 속해 있어도 첫 번째만 본다 — 다른 워크스페이스가 필요하면 사람에게 그 사실을 말한다.
- 첫 연결에서는 먼저 `org_clickup_collect` 로 확인한다. `collector_id` 가 있으면 꺼 둔 상태와 범위를 그대로 두고, 사람이 변경을 요청했을 때만 바꾼다. 새로 켤 때는 아래 입력에 `only_if_new:true` 를 함께 보내고, `kept:true` 면 기존 설정을 유지했다고 알린다.
- 켜기: `org_clickup_collect_set { enabled:true, scope:{ include_list_ids:"901,902" } }` — 범위는 꼭 `scope` 안에. 빼고 싶은 리스트만 정하려면 `exclude_list_ids`.
  - ⚠ `_set {enabled:true}` 는 가져오기를 **부른 사람의 연결**로 바꾼다. `member` 가 이 사람이 아니면 먼저 말하고 동의를 받는다.

## AI 가 바로 읽기

토큰을 저장하면 AI 가 그 사람의 클릭업을 직접 읽는 도구가 워크스페이스에 생긴다(수집을 켜지 않아도 된다. 읽기만 한다). `clickup_list_workspaces` 로 워크스페이스 id 를 얻고, 찾을 때는 `clickup_search_tasks`, 리스트를 따라 볼 때는 `clickup_list_spaces` → `clickup_list_folders` · `clickup_list_lists` → `clickup_list_tasks`, 하나를 읽을 때는 `clickup_get_task` · `clickup_get_task_comments` · `clickup_get_comment_replies` 를 쓴다. 클릭업에는 검색 API 가 없어 찾기는 최근에 바뀐 작업부터 읽어 거른다 — 결과의 `complete` 가 false 면 `next_page` 로 이어 찾은 뒤에 없다고 말한다.

## 확인

- 켜면 첫 가져오기가 바로 시작된다. 기다리지 말고 곧바로 한 번만 `org_clickup_collect` 의 `last_run` 을 보고, 프로젝트 탭에 클릭업 작업이 보이는지 `project_list_v6` 로 확인한다.
- 클릭업은 지식 정리 규칙(증류 업무)이 필요 없다 — 작업 자체가 프로젝트로 들어온다. 공통 규칙 «연결 뒤» 3은 건너뛴다.
