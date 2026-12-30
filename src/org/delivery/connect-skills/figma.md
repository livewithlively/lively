# liv-connect-figma — 피그마 연결

피그마 파일의 **코멘트**를 라이블리 자료함으로 모은다. 앱 등록 없이 **각자의 개인 액세스 토큰**으로 연결한다. 개인 AI 가 피그마 화면을 직접 읽는 연결은 이것과 별개다.

## 길 고르기

`org_connect_status` 의 `figma` 줄을 본다. 피그마의 길은 개인 토큰(`token`) 하나다 — 그 길의 `state` 마다:
- `connect` → «연결»부터 · `set_scope` → «모을 파일»부터 · `collecting` → «확인»만 하고, 범위를 바꾸려면 말해 달라고 한 줄 알린다.
- `ask_admin` → 토큰은 넣었지만 이 사람은 수집을 켤 수 없다 — 관리자에게 «피그마 수집 켜기»를 부탁하게 한다.
- `reconnect`(개인 토큰 길) → 저장한 토큰이 연결로 세지지 않는다. `token_check` 가 `rejected` 면 피그마가 그 토큰을 거절한 것이니 `token_note` 를 전하고 새 토큰을 만들어 넣는다. `unchecked` 면 토큰은 그대로 두고 `me_credential_verify { kind:"figma_token" }` 로 다시 확인한다. 둘 다 연결됐다고 말하지 않는다.
- 상태를 더 자세히 볼 때는 `org_figma_collect` 다(내 연결 `me_connected` · 켜짐 `enabled` · 범위 `scope` · 범위가 비었는지 `needs_scope` · 마지막 실행 `last_run`).

## 연결 — 개인 액세스 토큰

허용 범위는 이것들을 켠다(나중에 바꿀 수 없어 빠지면 토큰을 새로 만들어야 한다): `file_comments:read` · `file_content:read` · `file_metadata:read` · `current_user:read` · 팀 전체를 훑으려면 `folders:read`. 만료는 처음에 1일로 잡혀 있다. 그대로 만들면 다음 날 연결이 끊기니 가장 긴 90일로 바꾼다(2026-12-28 실측). 연결이 끝나면 «피그마 토큰은 90일까지만 쓸 수 있어서, 그때 새 토큰으로 한 번 더 연결해야 해요»라고 알린다.

브라우저가 있으면 토큰은 당신이 만들어 저장한다(사람 몫은 로그인뿐):
1. `browser_navigate { url:"https://www.figma.com/settings" }` 로 열고 Security ▸ Personal access tokens 의 [Generate new token]을 누른다. 로그인 화면이면 로그인만 `browser_handoff` 로 넘긴다.
   - 로그인한 뒤 `https://www.figma.com/settings` 가 파일 목록(`/files/…`)으로 돌아가면 다시 열지 않는다. 왼쪽 위 계정 이름 ▸ [Settings] ▸ [Security] 탭 순서로 누른다(2026-12-28 실측). 단추는 `browser_read { query:"Settings" }` 처럼 이름으로 찾는다.
2. 이름(예: Lively) · 만료 · 위 허용 범위를 당신이 채우고 [Generate token]을 누른다. 토큰이 나오면 읽지 말고 곧바로 `browser_capture_secret { target:"figma_token" }`.
3. 아래 4로 확인하고 `browser_navigate { url:"about:blank" }`.

브라우저가 없으면:
1. 사람에게: «피그마에서 Settings ▸ Security ▸ Personal access tokens 로 가서 새 토큰을 만들어 주세요. 만료는 처음에 1일로 돼 있으니 90일로 바꿔 주세요.» 위 허용 범위를 켜게 한다.
2. 토큰 넣기 — 라이블리 [가져오기] 화면의 피그마 칸에 넣게 안내한다(공통 «지키는 것» 6 — 주소는 `whoami` 의 `org.gateway_url` 뒤에 `/ui/#/connect/figma`). 사람이 대화에 붙이겠다고 하면 그 경고를 먼저 하고: `me_credential_set { kind:"figma_token", scope_key:"", secret:"figd_…", meta:{ auth_header:"X-Figma-Token", token_prefix:"" } }`.

4. `me_credential_verify { kind:"figma_token" }` 로 확인한다(토큰이 살아 있는지만 본다 — `current_user:read` 가 빠졌을 때만 그 이름이 돌아온다). 다른 허용 범위가 빠졌으면 첫 수집이 403 으로 알려 준다 — 그대로 전하고 새 토큰을 만든다(브라우저가 있으면 당신이).

## 모을 파일

- 피그마는 범위가 **꼭 있어야** 켜진다(비우면 `needs_scope` 로 켜지지 않는다). 둘 중 하나로 정한다:
  - 팀 전체: 팀 id 는 피그마가 목록으로 주지 않는다. 브라우저가 있으면 당신이 `https://www.figma.com/files` 를 열어 팀 페이지 주소 `figma.com/files/team/<숫자>/…` 의 숫자를 읽는다(없으면 사람에게 그 주소를 묻는다). 팀 id 가 있으면 `org_collect_scope_options { system:"figma", team_id:"<숫자>" }` 로 그 팀 파일 목록을 보고 고를 수 있다.
  - 파일 몇 개만: 위 팀 파일 목록에서 당신이 고른다. 목록이 없을 때만 사람에게 파일 링크를 받는다.
- 첫 연결에서는 먼저 `org_figma_collect` 로 확인한다. `collector_id` 가 있으면 꺼 둔 상태와 범위를 그대로 두고, 사람이 변경을 요청했을 때만 바꾼다. 새로 켤 때는 아래 입력에 `only_if_new:true` 를 함께 보내고, `kept:true` 면 기존 설정을 유지했다고 알린다.
- 켜기: `org_figma_collect_set { enabled:true, scope:{ file_keys:"<링크 또는 키, 공백 구분>" } }` 또는 `scope:{ team_ids:"<숫자>" }`.
  - 수집기는 사람마다 하나다 — 바꾸는 것은 이 사람의 범위뿐이다.

## 확인

- 켜면 첫 수집이 바로 시작된다. 기다리지 말고 곧바로 한 번만 `org_figma_collect` 의 `last_run` 을 본다. 들어온 자료: `source_list { system:"figma", limit:5 }`. 팀 전체가 403 으로 실패하면 토큰에 `folders:read` 가 빠진 것이다.
- 켤 때 «피그마 코멘트 정리 규칙»(증류 업무 `figma-comments`)이 함께 준비된다 — 처음이면 **켜진 채로** 만들어진다. 이미 있던 규칙은 그대로 둔다(꺼져 있으면 사람에게 확인받고 `org_distill_duty_figma_ensure { enable:true }`).
