# liv-connect-dropbox — 드롭박스 연결

## 길 고르기

`org_connect_status` 의 `dropbox` 줄의 `routes` 에서 사람이 지정한 제공자의 `ai` 길을 따른다. 지정하지 않았으면 `recommended` 로 고른다. 그 길이 없거나 `off` 이면 그 이유를 알리고 다른 계정으로 바꾸지 않는다.
- Claude는 `liv-connect-claude` 로 Claude의 Dropbox 커넥터를 연결한다. Claude 팀·엔터프라이즈 요금제는 Claude 조직 관리자가 Dropbox 커넥터를 먼저 허용해야 할 수 있다. 커넥터 목록에 Dropbox가 보이지 않아 Claude 조직 관리자의 허용이 필요하면 그 사실을 알리고 멈춘다.
- ChatGPT는 `liv-connect-chatgpt` 로 ChatGPT의 Dropbox 앱을 연결한다. 이 길에는 설치 주소(`ai_connect_url`)가 없다. `liv-connect-chatgpt` 의 «주소가 없을 때»대로 ChatGPT의 앱 메뉴에서 Dropbox를 이름으로 찾는다.
- 드롭박스 계정 선택과 권한 허용은 `browser_handoff` 로 사람에게 맡긴다. 드롭박스 팀 관리자가 이 연결을 막았으면 그 사실을 알리고 멈춘다. 직접 등록하거나 다른 앱을 연결하지 않는다.

## 확인

같은 제공자의 `member_ai_connectors_refresh` 성공 뒤 `org_connect_status` 의 같은 길이 `connected` 인지 확인한다. 연결만 확인했다고 알리고 끝낸다. 파일 접근 여부는 따로 확인해야 한다. 자동 수집, 자료 정리, 앱 등록을 시작하지 않는다.
