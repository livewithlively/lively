# liv-connect-onedrive — 원드라이브 연결

## 길 고르기

`org_connect_status` 의 `onedrive` 줄의 `routes` 에서 사람이 지정한 제공자의 `ai` 길을 따른다. 지정하지 않았으면 `recommended` 로 고른다. 그 길이 없거나 `off` 이면 그 이유를 알리고 다른 계정으로 바꾸지 않는다.
- Claude는 `liv-connect-claude` 로 Microsoft 365를 연결한다. 아웃룩과 같은 커넥터라 이미 연결했다면 다시 허용받지 않는다.
- ChatGPT는 `liv-connect-chatgpt` 로 Microsoft SharePoint를 연결한다. 회사·학교 원드라이브만 지원한다. 개인 계정이면 Claude의 개인 계정 지원 여부를 안내한다.
- 계정 선택과 권한 동의는 `browser_handoff` 로 사람에게 맡긴다. 관리자 승인이 필요하면 그 사실을 알린다. 직접 등록하거나 다른 앱을 연결하지 않는다.

## 확인

같은 제공자의 `member_ai_connectors_refresh` 성공 뒤 `org_connect_status` 의 같은 길이 `connected` 인지 확인한다. 연결만 확인했다고 알리고 끝낸다. 파일 접근 여부는 따로 확인해야 한다. 자동 수집, 자료 정리, 앱 등록을 시작하지 않는다.
