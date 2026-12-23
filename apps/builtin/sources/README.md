# 자료 (sources)

올린 파일, 연결한 앱에서 모은 대화와 문서, 라이블리에서 만든 글을 한 자리에서 찾아 읽는 앱입니다. 서버 코드는 코어에 있습니다.

- `lively-app.json` 이름과 주소(`#/sources`)
- `ui/main.ts` 화면 입구, `ui/app.ts` 목록과 원문, `ui/side.ts` 사이드바, `ui/sources.css` 이 앱만 쓰는 스타일
- `ui/plan.ts` 들어온 길을 가르고 사이드바의 줄을 세우는 셈. 화면 없이 시험합니다(`src/v6/source-origin.test.ts`)

사이드바는 앱이 줄과 단추만 내고(`side`), 틀과 높이에 맞춘 줄 나누기는 셸이 합니다. 파일 링크 화면(`#/f`)도 이 사이드바를 씁니다. 파일 원문은 셸의 공용 미리보기(`@lively/shell` 의 `buildFilePreview`)로 그립니다.
