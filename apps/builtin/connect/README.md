# 가져오기 (connect)

AI 계정, 파일, 쓰던 앱(슬랙 · 노션 · 구글 등), 코드 저장소, 데이터베이스를 잇는 앱입니다. 주소는 `#/connect` 이고, 처음 설정(`#/welcome`)도 이 화면입니다.

- `lively-app.json` 이름, 권한, 주소
- `ui/main.ts` 화면 입구. 주소를 읽어 화면을 세우고, 처음 설정 동안 셸을 잠급니다
- `ui/app.ts` 첫 화면과 «맡긴 차례»(고른 앱을 하나씩 연결 도우미에게 맡기는 일), `ui/hub-model.ts` 그 판정, `ui/run-store.ts` 차례를 이 기기에 적고 되살리는 꼴
- `ui/drive.ts` 연결을 AI 세션에 맡기는 길(세션 화면, 브라우저, 도우미의 상태), `ui/browser.ts` 함께 쓰는 브라우저 칸, `ui/run.ts` 연결 세션 열기
- `ui/detail.ts` 앱 하나의 상세, `ui/routes.ts` 연결 길, `ui/board.ts` · `ui/board-model.ts` 구성원별 Claude 커넥터, `ui/admin.ts` 관리자 설정, `ui/axes.ts` 연결과 수집의 상태 판정, `ui/notion-pick.ts` 노션 페이지 고르기 안내
- `ui/device-ai.ts` · `ui/device-slider.ts` 컴퓨터마다의 AI 로그인, `ui/account-drawer.ts` 계정 관리 칸, `ui/upload-files.ts` 올린 파일 창
- `ui/team.ts` · `ui/team-progress.ts` 팀 랜딩에서 온 사람의 처음 설정
- `ui/connect.css` 스타일

연결과 수집은 코어에 있습니다(`src/org/connect-routes.ts`, `src/capabilities/connect-status.ts`, `src/capabilities/delivery/connect-run.ts`, `src/org/collect`). 연결 길의 말과 단추(`web/lib/connect-routes-view.ts`), AI 로그인 칸(`web/ai-login-panel.ts`, `web/v2/onboarding-ai.ts`), 파일 올리기(`web/v2/hub-upload.ts`)는 셸의 다른 화면도 써서 셸에 있습니다.
