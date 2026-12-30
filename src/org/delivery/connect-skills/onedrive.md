# liv-connect-onedrive — 원드라이브 연결

## 길 고르기

`org_connect_status` 의 `onedrive` 줄의 `routes` 에서 사람이 지정한 제공자의 `ai` 길을 따른다. 지정하지 않았으면 `recommended` 로 고른다. 그것이 `app` 길이면 아래 «라이블리 앱» 으로 간다. 그 길이 없거나 `off` 이면 그 이유를 알리고 다른 계정으로 바꾸지 않는다.
- Claude는 `liv-connect-claude` 로 Microsoft 365를 연결한다. 아웃룩과 같은 커넥터라 이미 연결했다면 다시 허용받지 않는다.
- ChatGPT는 `liv-connect-chatgpt` 로 Microsoft SharePoint를 연결한다. 회사·학교 원드라이브만 지원한다. 개인 계정이면 Claude의 개인 계정 지원 여부를 안내한다.
- 계정 선택과 권한 동의는 `browser_handoff` 로 사람에게 맡긴다. 관리자 승인이 필요하면 그 사실을 알린다. AI 길을 하던 중에 앱을 등록하거나 다른 앱을 연결하지 않는다.

## 라이블리 앱

`routes` 에 `kind:"app"` 길이 있을 때만 이 절을 따른다. 그 길이 없으면 라이블리 앱이 아직 준비되지 않은 것이다. 이 길은 원드라이브 파일을 자료함으로 모은다. 사람이 AI 계정을 지정했으면 그 요청을 우선한다.

- `collecting` → «확인»만 한다. `set_scope` → «켜기»부터. `connect` · `reconnect` → «연결»부터.
- `register` → «앱 등록»부터(이 사람이 등록할 수 있다). `ask_admin` → 관리자에게 «라이블리 [가져오기] ▸ 원드라이브에서 ‹앱 등록› 또는 수집 켜기»를 부탁하게 한다.

{{registration}}

### 연결

1. `org_onedrive_connect {}` 를 부른다 → `authorization_url`. 브라우저가 있으면 그 주소를 직접 열어 끝까지 진행한다. 없으면 그 링크를 준다. 링크는 10분 동안만 쓸 수 있다.
2. 회사 계정이면 관리자가 먼저 허용해야 할 수 있다. «관리자 승인 필요»가 뜨면 `org_outlook_admin_consent { app:"onedrive" }` 의 `url` 을 회사 Microsoft 365 관리자에게 보내게 하고, 허용한 뒤 1부터 다시 한다. 아웃룩을 이미 연결했어도 파일 권한은 따로 허용한다.
3. `org_onedrive_collect` 로 `me_connected=true` 를 확인한다. 처음 연결하면 권한과 공개범위 조건에 따라 수집도 켜진다. AI 가 파일을 찾아 읽는 도구도 함께 준비된다.

### 켜기

- `org_onedrive_collect_set { enabled:true }`. 폴더로 좁히려면 `scope:{ folders:"/기획/2026" }` 처럼 경로를 준다. 비우면 전체이고, 고른 폴더 아래의 폴더까지 읽는다.
- 새로 모으는 파일은 연결한 사람만 본다. 워크스페이스가 자료 공개범위를 쓰지 않으면 구성원이 함께 보므로 먼저 말하고 동의를 받는다.

### 확인

- 1~2분 뒤 `org_onedrive_collect` 의 `last_run` 을 본다. 들어온 자료: `source_list { kind:"onedrive_file", limit:5 }`. 바뀐 파일은 다음 수집 때 다시 읽고, 지운 파일은 자료함에서도 지운다.
- PDF와 그림은 이름과 주소만 들어온다. 정리 규칙(`onedrive-documents`)은 수집을 켤 때 처음 한 번 만든다.

## AI 계정으로 연결했을 때 확인

같은 제공자의 `member_ai_connectors_refresh` 성공 뒤 `org_connect_status` 의 같은 길이 `connected` 인지 확인한다. 연결만 확인했다고 알리고 끝낸다. 파일 접근 여부는 따로 확인해야 한다. AI 계정 길에서는 자동 수집, 자료 정리, 앱 등록을 시작하지 않는다.
