# 앱빌더 (builder)

앱을 만들고 고치고 팀에 넣는 앱입니다. 서버 코드는 코어에 있습니다.

- `lively-app.json` 이름과 주소(`#/builder`)
- `ui/main.ts` 화면 입구, `ui/app.ts` 앱 목록과 배포 설정, `ui/side.ts` 사이드바, `ui/model.ts` 둘이 함께 읽는 목록, `ui/builder.css` 이 앱만 쓰는 스타일
- `ui/studio.ts` 앱 만들기 여섯 단계, `ui/flow.ts` 단계마다 주고받는 글의 규칙, `ui/studio-ai.ts` 어느 AI로 여는가, `ui/rec.ts` 이 브라우저에 두는 기록
- `ui/review.ts` 실제 화면 위의 코멘트, `ui/wire-board.ts` 와이어프레임 보드, `ui/try-session.ts` 시험 세션
- `ui/publish-preview.ts` 공개하기 전 확인, `ui/spec-page.ts`와 `ui/spec-view.ts` 개발 정보, `ui/folder.ts` 앱 폴더 줄, `ui/names.ts` 사람 이름

셸의 다른 화면(세션 목록, 앱 찾기, 앱 화면)도 쓰는 규칙은 셸에 있습니다: `web/lib/builder-flow.ts`(주소와 세션 이름), `web/lib/studio-flow.ts`(판 이름과 탐침), `web/lib/studio-rec.ts`(만들던 앱인가).

시험은 `scripts/`의 `builder-*`, `studio-*`, `review-*`, `app-studio-flow`, `app-folder-text`입니다. 서버 없이 앱 화면을 크롬에서 돌립니다.
